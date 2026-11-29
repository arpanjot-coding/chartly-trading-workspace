"""Pure browser orchestration around the authoritative paper matching engine.

Executed unchanged by CPython and the private browser Python worker. Persistence,
request receipts and account ownership belong to the caller's IndexedDB transaction.
No order path in this module can contact a broker.
"""

from __future__ import annotations

import hashlib
import json
from copy import deepcopy
from datetime import UTC, date, datetime, timedelta
from decimal import ROUND_HALF_EVEN, Decimal, localcontext
from zoneinfo import ZoneInfo

from services.dataset_quality import INTERVAL_SECONDS, _calendar_windows, _gap
from services.paper_engine import (
    PaperEngineError,
    advance_bar,
    apply_command,
    initial_state,
    normalize_config,
    summary,
    validate_state,
)


def _fail(code, status=409):
    raise PaperEngineError("paper." + code, status=status)


def _json(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _hash(value):
    return hashlib.sha256(_json(value).encode()).hexdigest()


def _number(value):
    value = Decimal(value)
    text = format(value, "f")
    return (text.rstrip("0").rstrip(".") if "." in text else text) if value else "0"


def _instant(value):
    return (
        datetime.fromtimestamp(value, UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    )


def _run_window(run):
    result = []
    for name in ("rangeStart", "rangeEnd"):
        raw = run.get(name)
        if not raw:
            result.append(None)
            continue
        if not isinstance(raw, str) or len(raw) != 10:
            _fail("invalid_run_window")
        try:
            day = date.fromisoformat(raw)
            if day.isoformat() != raw:
                _fail("invalid_run_window")
            at = datetime.combine(day, datetime.min.time(), UTC)
            if name == "rangeEnd":
                at += timedelta(days=1)
            result.append(at.timestamp())
        except (ValueError, OverflowError):
            _fail("invalid_run_window")
    if result[0] is not None and result[1] is not None and result[0] >= result[1]:
        _fail("invalid_run_window")
    return result


def market_window(version, run, raw_bars, branch_from=None):
    """Freeze observed-close availability using the same declared calendar helpers."""
    metadata = version["metadata"]
    interval = metadata["interval"]
    if (
        interval not in INTERVAL_SECONDS
        or metadata.get("adjustment") != "none"
        or metadata.get("priceBasis") != "raw"
    ):
        _fail("unsupported_history")
    start, end = _run_window(run)
    start = max(version["start"], start if start is not None else version["start"])
    if branch_from is not None:
        start = max(start, branch_from)
    end = min(version["end"] + 0.000001, end if end is not None else version["end"] + 0.000001)
    if start >= end:
        _fail("empty_window")
    publication = datetime.fromisoformat(version["createdAt"].replace("Z", "+00:00")).timestamp()
    calendar = metadata["calendar"]
    zone = ZoneInfo(calendar["timezone"])
    duration = INTERVAL_SECONDS[interval]
    windows_cache = {}

    def windows(day):
        if day not in windows_cache:
            windows_cache[day] = _calendar_windows(day, calendar)
        return windows_cache[day]

    bars, previous, gap_budget = [], None, [36600]
    for row in raw_bars:
        at = row["timestamp"]
        if not start <= at < end:
            continue
        close = at + duration
        if calendar["id"] != "unknown":
            day = datetime.fromtimestamp(at, UTC).astimezone(zone).date()
            ranges = windows(day)
            if interval == "D":
                if not ranges:
                    _fail("calendar_unavailable")
                close = max(item[1] for item in ranges) / 1_000_000
            else:
                prior = windows(day - timedelta(days=1)) if day.year > 1 else []
                if ranges is None or prior is None:
                    _fail("calendar_unavailable")
                containing = [b / 1_000_000 for a, b in ranges + prior if a <= at * 1_000_000 < b]
                if not containing:
                    _fail("outside_declared_session")
                close = min(close, max(containing))
        elif interval == "D":
            _fail("calendar_unavailable")
        if close <= at:
            _fail("noncausal_calendar")
        if close > publication:
            continue
        bar = {
            "index": len(bars),
            "time": at,
            "availableAt": close,
            **{key: row[key] for key in ("open", "high", "low", "close")},
        }
        if previous is not None:
            if at < previous["availableAt"]:
                _fail("overlapping_observations")
            present, missing = _gap(
                int(previous["time"] * 1_000_000),
                int(at * 1_000_000),
                calendar,
                interval,
                gap_budget,
            )
            if present:
                bar["gap"] = {
                    "kind": "unknown"
                    if missing is None
                    else "missing"
                    if missing
                    else "declared_closure",
                    "missingCount": missing,
                    "from": previous["time"],
                    "to": at,
                }
        bars.append(bar)
        previous = bar
    if not 2 <= len(bars) <= 50000:
        _fail("confirmed_history_required")
    return bars, {
        "from": bars[0]["time"],
        "to": bars[-1]["time"],
        "count": len(bars),
        "firstAvailableAt": bars[0]["availableAt"],
        "lastAvailableAt": bars[-1]["availableAt"],
    }


def _checkpoint(record):
    state = record["state"]
    checksum = _hash(state)
    return {
        "schemaVersion": 1,
        "id": "papercheckpoint_"
        + _hash([record["manifest"]["id"], record["revision"], checksum])[:40],
        "runId": record["manifest"]["id"],
        "revision": record["revision"],
        "playhead": _instant(state["asOf"]),
        "ledgerSequence": state["sequence"],
        "stateChecksum": checksum,
        "stateArtifactId": "paperstate_" + checksum,
        "createdAt": record["updatedAt"],
        "updatedAt": record["updatedAt"],
        "ownerId": record["manifest"]["ownerId"],
        "workspaceId": record["manifest"]["workspaceId"],
    }


def _source(record, run, version, raw_bars):
    _scope(record, run)
    if (
        version["id"] != record["datasetVersionId"]
        or version["checksum"] != record["datasetChecksum"]
        or run.get("datasetVersionId") != version["id"]
        or run.get("datasetChecksum") != version["checksum"]
    ):
        _fail("source_mismatch")
    bars, window = market_window(version, run, raw_bars, record["window"]["from"])
    if window != record["window"]:
        _fail("source_window_changed")
    state = record["state"]
    cursor = state["cursor"]
    if type(cursor) is not int or not -1 <= cursor < len(bars):
        _fail("checkpoint_source_mismatch")
    if state["asOf"] != (bars[cursor]["availableAt"] if cursor >= 0 else window["from"]):
        _fail("checkpoint_source_mismatch")
    if cursor >= 0 and state["lastBar"] != {
        key: value for key, value in bars[cursor].items() if key != "gap"
    }:
        _fail("checkpoint_source_mismatch")
    validate_state(record["config"], state)
    return bars


def _scope(record, run):
    if (
        record["runId"] != run["id"]
        or record["profileId"] != run["portfolioId"]
        or record["manifest"]["bookId"] != "paper:" + str(run["id"])
    ):
        _fail("projection_scope_mismatch")


def verify_record(record, run, version, raw_bars):
    """Validate the frozen source before branching an existing checkpoint."""
    return _source(record, run, version, raw_bars), deepcopy(record["window"])


def refresh_record(record, revision, at):
    """Invalidate pre-restore commands without changing any financial facts."""
    if type(revision) is not int or not record["revision"] < revision <= 9007199254740991:
        _fail("invalid_revision", 400)
    validate_state(record["config"], record["state"])
    result = deepcopy(record)
    result["revision"] = revision
    result["updatedAt"] = at
    result["checkpoint"] = _checkpoint(result)
    return result


def prepare_record(
    run, profile, version, raw_bars, config, origin_id, owner_id, at, parent=None, branch_from=None
):
    if run.get("status") != "Draft" or run.get("archivedAt") or profile.get("archivedAt"):
        _fail("new_draft_required")
    if version.get("archivedAt") or version.get("quarantine"):
        _fail("history_unavailable")
    metadata = version["metadata"]
    if (
        run.get("datasetVersionId") != version["id"]
        or run.get("datasetChecksum") != version["checksum"]
    ):
        _fail("source_mismatch")
    if run["symbol"] != metadata["symbol"] or run["timeframe"] != metadata["interval"]:
        _fail("source_mismatch")
    currency = run.get("currency") or profile.get("currency")
    if currency != metadata.get("currency"):
        _fail("currency_conversion_unavailable")
    supplied = deepcopy(config)
    for key in ("symbol", "exchange", "interval", "currency"):
        if supplied.get("instrument", {}).get(key) != metadata.get(key):
            _fail("source_mismatch")
    bars, window = market_window(version, run, raw_bars, branch_from)
    for bar in bars:
        for key in ("open", "high", "low", "close"):
            if not Decimal(0) < Decimal(bar[key]) <= Decimal("1e18"):
                _fail("nonpositive_history_unsupported")
    supplied["startTime"] = bars[0]["time"]
    config = normalize_config(supplied)
    if Decimal(config["startingCash"]) > Decimal("1e18"):
        _fail("journal_precision_unsupported")
    identity = owner_id + "|" + origin_id + "|" + str(run["id"])
    manifest_id = "paperrun_" + hashlib.sha256(identity.encode()).hexdigest()[:40]
    manifest = {
        "schemaVersion": 1,
        "id": manifest_id,
        "ownerId": owner_id,
        "workspaceId": "workspace_" + _hash([owner_id, origin_id])[:40],
        "projectId": "practice_" + _hash([identity, run["portfolioId"]])[:40],
        "accountId": "paperaccount_" + _hash(identity)[:40],
        "bookId": "paper:" + str(run["id"]),
        "datasetVersionId": version["id"],
        "instrumentId": "instrument_" + _hash(config["instrument"])[:40],
        "mode": "paper_replay",
        "engine": {
            "name": "chartly-paper",
            "version": "1",
            "capabilityId": "paper_linear_native_v1",
        },
        "startingCash": {"value": config["startingCash"], "currency": currency},
        "rangeStart": _instant(window["from"]),
        "rangeEnd": _instant(window["lastAvailableAt"]),
        "costModelId": "papercost_" + _hash(config["costs"])[:40],
        "fillPolicyId": "native_ohlc_conservative_v1",
        "seed": config["seed"],
        "revision": 1,
        "createdAt": at,
        "updatedAt": at,
    }
    state = initial_state(config)
    if parent:
        state, _ = advance_bar(config, state, bars[0])
    record = {
        "version": 1,
        "originId": origin_id,
        "runId": run["id"],
        "profileId": run["portfolioId"],
        "revision": 1,
        "status": "ready",
        "config": config,
        "manifest": manifest,
        "state": state,
        "createdAt": at,
        "updatedAt": at,
        "datasetVersionId": version["id"],
        "datasetChecksum": version["checksum"],
        "window": window,
    }
    if parent:
        record["parent"] = deepcopy(parent)
    record["checkpoint"] = _checkpoint(record)
    return record


def transition(record, run, version, raw_bars, action, payload, request_id, at):
    result = deepcopy(record)
    if record["status"] == "finished":
        _fail("finished")
    if record["revision"] >= 5000:
        _fail("command_budget", 413)
    state, config = result["state"], result["config"]
    bars = _source(record, run, version, raw_bars)
    if action in ("start", "pause", "finish"):
        if payload:
            _fail("invalid_command", 400)
        if action == "pause" and record["status"] == "ready":
            _fail("start_required")
        if action == "finish":
            for order in list(state["orders"]):
                if order["status"] == "pending":
                    if state["status"] == "ready":
                        _fail("invalid_state")
                    state, _ = apply_command(
                        config,
                        state,
                        {
                            "id": "paper_finish_" + _hash([request_id, order["id"]])[:40],
                            "type": "cancel",
                            "orderId": order["id"],
                        },
                    )
        result["status"] = {"start": "in_progress", "pause": "paused", "finish": "finished"}[action]
    elif action == "advance":
        count = payload.get("count")
        if set(payload) != {"count"} or type(count) is not int or not 1 <= count <= 500:
            _fail("advance_budget", 400)
        if record["status"] == "ready":
            _fail("start_required")
        if state["cursor"] >= len(bars) - 1:
            _fail("end_of_history")
        for bar in bars[state["cursor"] + 1 : state["cursor"] + count + 1]:
            state, _ = advance_bar(config, state, bar)
    elif action in ("order", "cancel", "close"):
        if record["status"] not in ("in_progress", "paused"):
            _fail("start_required")
        if action != "cancel" and state["cursor"] >= len(bars) - 1:
            _fail("end_of_history")
        for name in ("quantity", "limitPrice", "stopPrice", "stopLoss", "takeProfit"):
            if name in payload:
                value = Decimal(payload[name])
                if (
                    not value.is_finite()
                    or abs(value) > Decimal("1e18")
                    or value.as_tuple().exponent < -18
                ):
                    _fail("journal_precision_unsupported")
        state, _ = apply_command(
            config,
            state,
            {**payload, "id": "paper_command_" + _hash(request_id)[:40], "type": action},
        )
    else:
        _fail("invalid_action", 400)
    state["status"] = result["status"]
    result["state"] = state
    result["revision"] += 1
    result["updatedAt"] = at
    result["checkpoint"] = _checkpoint(result)
    return result


def project_trades(record, existing_trades, at):
    """Expose engine fill facts, preserving reviews and decimal-string amounts."""
    trades = deepcopy(existing_trades)
    instrument = record["config"]["instrument"]
    with localcontext() as context:
        context.prec = 100
        for position in record["state"]["positions"]:
            position_key = (
                "paper_position_" + _hash([record["manifest"]["id"], position["id"]])[:40]
            )
            existing = next(
                (
                    row
                    for row in trades
                    if row.get("positionKey") == position_key
                    and row.get("sessionId") == record["runId"]
                ),
                None,
            )
            fills = [row for row in record["state"]["fills"] if row["positionId"] == position["id"]]
            if not fills:
                _fail("position_missing_fill")
            realized = []
            for fill in fills:
                if fill["kind"] == "entry" and Decimal(fill["fee"]) == 0:
                    continue
                realization = {
                    "id": fill["id"],
                    "kind": "fee" if fill["kind"] == "entry" else "exit",
                    "quantity": "0" if fill["kind"] == "entry" else fill["quantity"],
                    "closedAt": _instant(fill["time"]),
                    "netPnl": _number(Decimal(fill["grossPnl"]) - Decimal(fill["fee"])),
                    "grossPnl": fill["grossPnl"],
                    "commission": fill["fee"],
                    "fees": "0",
                    "swap": "0",
                    "sourceEventKey": fill["id"],
                }
                if fill["kind"] == "exit":
                    realization["exitPrice"] = fill["price"]
                realized.append(realization)
            net = sum((Decimal(row["netPnl"]) for row in realized), Decimal(0))
            gross = sum((Decimal(row["grossPnl"]) for row in realized), Decimal(0))
            fees = sum((Decimal(fill["fee"]) for fill in fills), Decimal(0))
            exit_qty = Decimal(position["exitQuantity"])
            exit_price = (
                _number(
                    (Decimal(position["exitNotional"]) / exit_qty).quantize(
                        Decimal("0.000000000000000001")
                    )
                )
                if exit_qty
                else None
            )
            closed = position["status"] == "closed"
            row = {
                **deepcopy(existing or {}),
                "id": existing["id"]
                if existing
                else max((item["id"] for item in trades), default=0) + 1,
                "portfolioId": record["profileId"],
                "sessionId": record["runId"],
                "origin": "simulator",
                "eventType": "trade",
                "journalBookId": record["manifest"]["bookId"],
                "positionKey": position_key,
                "externalId": position["orderId"],
                "pair": instrument["symbol"],
                "direction": "Buy" if position["side"] == "buy" else "Sell",
                "currency": instrument["currency"],
                "quantityUnit": {
                    "share": "shares",
                    "base_asset": "coins",
                    "contract": "contracts",
                    "lot": "lots",
                }[instrument["quantityUnit"]],
                "openDate": _instant(position["entryTime"]),
                "closeDate": _instant(position["closedTime"]) if closed else "",
                "result": "Open"
                if not closed
                else "Win"
                if net > 0
                else "Loss"
                if net < 0
                else "Break Even",
                "amounts": {
                    "quantity": position["initialQuantity"],
                    "entryPrice": position["entryPrice"],
                    "exitPrice": exit_price,
                    "netPnl": _number(net) if realized else None,
                    "grossPnl": _number(gross) if realized else None,
                    "commission": _number(fees),
                    "fees": "0",
                    "swap": "0",
                    "riskAmount": (existing or {}).get("amounts", {}).get("riskAmount"),
                },
                "remainingQuantity": position["quantity"],
                "realizations": realized,
                "sourceEventKeys": [fill["id"] for fill in fills],
                "timeframe": instrument["interval"],
                "strategy": (existing or {}).get("strategy", "Historical paper"),
                "technicalNotes": (existing or {}).get("technicalNotes", ""),
                "emotionalNotes": (existing or {}).get("emotionalNotes", ""),
                "otherNotes": (existing or {}).get("otherNotes", ""),
                "reviewStatus": (existing or {}).get("reviewStatus", "unreviewed"),
                "reviewRevision": (existing or {}).get("reviewRevision", 0),
                "factRevision": len(fills),
                "entryPrice": float(position["entryPrice"]),
                "exitPrice": float(exit_price) if exit_price is not None else 0,
                "lots": float(position["initialQuantity"]),
                "pnl": float(net),
                "netPnl": float(net),
                "grossPnl": float(gross),
                "commission": float(fees),
                "fees": 0,
                "swap": 0,
                "sl": float(position.get("stopLoss", 0)),
                "tp": float(position.get("takeProfit", 0)),
                "rr": (existing or {}).get("rr", 0),
                "duration": (
                    position.get("closedTime", record["state"]["asOf"]) - position["entryTime"]
                )
                / 60,
            }
            if existing is None:
                trades.append(row)
            else:
                existing.clear()
                existing.update(row)
    return trades


def report(record, run):
    _scope(record, run)
    state, config = record["state"], record["config"]
    validate_state(config, state)
    closed = [row for row in state["positions"] if row["status"] == "closed"]
    with localcontext() as context:
        context.prec = 100
        results = [
            Decimal(row["realizedGross"]) - Decimal(row["entryFee"]) - Decimal(row["exitFees"])
            for row in closed
        ]
        wins = sum(value > 0 for value in results)
        profit = sum((value for value in results if value > 0), Decimal(0))
        loss = -sum((value for value in results if value < 0), Decimal(0))
        facts = [
            ("realized_net", summary(config, state)["netPnl"], "currency", 1, None),
            ("unrealized_pnl", state["unrealized"], "currency", 1, None),
            ("fees", state["fees"], "currency", 1, None),
            (
                "win_rate",
                _number(
                    (Decimal(wins) / len(closed) * 100).quantize(
                        Decimal("0.00000001"), rounding=ROUND_HALF_EVEN
                    )
                )
                if closed
                else None,
                "percent",
                len(closed),
                "empty_sample" if not closed else None,
            ),
            (
                "profit_factor",
                _number((profit / loss).quantize(Decimal("0.00000001"), rounding=ROUND_HALF_EVEN))
                if loss
                else None,
                "ratio",
                len(closed),
                "empty_sample" if not closed else "zero_denominator" if not loss else None,
            ),
            ("max_drawdown", state["maxDrawdown"], "currency", state["cursor"] + 2, None),
            ("max_drawdown_percent", state["maxDrawdownPct"], "percent", state["cursor"] + 2, None),
        ]
    metrics = [
        {
            "id": record["manifest"]["id"] + "_" + name,
            "metricId": name,
            "unit": unit,
            "sampleSize": sample,
            "currency": config["instrument"]["currency"],
            "formulaVersion": "paper-linear-report-v1",
            "denominatorPolicy": "completed_positions_only"
            if name in ("win_rate", "profit_factor")
            else "observed_account_state",
            **({"value": value} if value is not None else {"unavailableReason": unavailable}),
        }
        for name, value, unit, sample, unavailable in facts
    ]
    result = {
        "format": "chartly-paper-report",
        "version": 1,
        "runId": record["runId"],
        "profileId": record["profileId"],
        "name": run.get("name", "Paper session"),
        "status": record["status"],
        "revision": record["revision"],
        "manifest": deepcopy(record["manifest"]),
        "checkpoint": deepcopy(record["checkpoint"]),
        "source": {
            "datasetVersionId": record["datasetVersionId"],
            "checksum": record["datasetChecksum"],
        },
        "instrument": deepcopy(config["instrument"]),
        "costs": deepcopy(config["costs"]),
        "policy": deepcopy(config["policy"]),
        "seed": config["seed"],
        "currency": config["instrument"]["currency"],
        "startingCash": config["startingCash"],
        "summary": summary(config, state),
        "metrics": metrics,
        "coverage": {
            **record["window"],
            "cursorIndex": state["cursor"],
            "asOf": state["asOf"],
            "observedCount": state["cursor"] + 1,
        },
        "equityCurve": deepcopy(state["equityCurve"]),
        "curveStride": state["curveStride"],
        "orders": deepcopy(state["orders"]),
        "positions": deepcopy(state["positions"]),
        "fills": deepcopy(state["fills"]),
        "ledger": deepcopy(state["ledger"]),
        "assumptions": [
            "Native OHLC only; no exchange queue or tick-path certification.",
            "Finishing preserves marked open exposure and does not fabricate an exit.",
            "Costs are declared by the user; no provider's actual execution is guaranteed.",
            "This is an independent paper account with one-times notional collateral.",
        ],
        "links": {
            "chart": f"/trading?profileId={record['profileId']}&runId={record['runId']}",
            "journal": f"/workspace/profiles/{record['profileId']}/journal?book={record['manifest']['bookId']}",
        },
    }
    if record.get("parent"):
        result["parent"] = deepcopy(record["parent"])
    result["checksum"] = _hash(result)
    return result


def public_session(record, run):
    state = record["state"]
    result = {
        key: deepcopy(record[key])
        for key in (
            "version",
            "originId",
            "runId",
            "profileId",
            "revision",
            "status",
            "config",
            "manifest",
            "checkpoint",
            "window",
        )
    }
    result.update(
        {
            key: state.get(key)
            for key in (
                "cash",
                "equity",
                "available",
                "collateral",
                "realizedGross",
                "fees",
                "unrealized",
                "markPrice",
            )
        }
    )
    compact = report(record, run)
    for key in ("equityCurve", "orders", "positions", "fills", "ledger"):
        compact.pop(key, None)
    result.update(
        cursorIndex=state["cursor"],
        asOf=state["asOf"],
        totalBars=record["window"]["count"],
        orders=deepcopy(state["orders"]),
        positions=deepcopy(state["positions"]),
        fills=deepcopy(state["fills"][-100:]),
        ledger=deepcopy(state["ledger"][-100:]),
        report=compact,
        bookId=record["manifest"]["bookId"],
    )
    return result


def compare(reports):
    if (
        not isinstance(reports, list)
        or not 1 <= len(reports) <= 20
        or len({row["manifest"]["id"] for row in reports}) != len(reports)
    ):
        _fail("invalid_comparison", 400)
    return {
        "version": 1,
        "scope": "independent-paper-sessions",
        "runs": deepcopy(reports),
        "combinedEquity": None,
        "combinedEquityUnavailableReason": "independent_accounts",
        "pooledMetrics": None,
        "currencyConversion": "none",
        "selectedCount": len(reports),
    }
