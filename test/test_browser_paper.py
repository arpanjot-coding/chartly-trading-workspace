"""Private-browser paper orchestration retains the native engine's causal fills."""

from copy import deepcopy

import pytest

from services import browser_paper as browser
from services.paper_engine import PaperEngineError, advance_bar, initial_state, normalize_config

AT = "2026-11-29T10:00:00.000Z"


def fixture():
    run = {
        "id": 1,
        "portfolioId": 1,
        "name": "Owned run",
        "status": "Draft",
        "symbol": "EXAMPLE",
        "timeframe": "1m",
        "datasetVersionId": "dataset_one",
        "datasetChecksum": "a" * 64,
    }
    profile = {"id": 1, "currency": "USD"}
    version = {
        "id": "dataset_one",
        "checksum": "a" * 64,
        "start": 1000,
        "end": 1120,
        "createdAt": AT,
        "metadata": {
            "symbol": "EXAMPLE",
            "exchange": "LOCAL",
            "interval": "1m",
            "currency": "USD",
            "priceBasis": "raw",
            "adjustment": "none",
            "calendar": {"id": "unknown", "timezone": "UTC", "sessions": [], "exceptions": {}},
        },
    }
    bars = [
        {
            "timestamp": 1000 + index * 60,
            "open": str(value),
            "high": str(value + 2),
            "low": str(value - 2),
            "close": str(value + 1),
            "volume": "1",
        }
        for index, value in enumerate([100, 105, 110])
    ]
    config = {
        "version": 1,
        "instrument": {
            "symbol": "EXAMPLE",
            "exchange": "LOCAL",
            "interval": "1m",
            "currency": "USD",
            "quantityUnit": "share",
            "quantityStep": "1",
            "priceTick": "1",
            "multiplier": "1",
            "quantityScale": 0,
            "priceScale": 0,
        },
        "startingCash": "10000",
        "moneyScale": 2,
        "costs": {"spreadTicks": 0, "slippageTicks": 0, "feeBps": "0", "feePerFill": "1"},
        "policy": {"id": "native-ohlc-conservative-v1", "gap": "next-observed"},
        "seed": 0,
    }
    return run, profile, version, bars, config


def prepared():
    run, profile, version, bars, config = fixture()
    record = browser.prepare_record(
        run, profile, version, bars, config, "browser_origin", "principal_" + "1" * 32, AT
    )
    return run, version, bars, record


def step(record, run, version, bars, action, payload=None, request="command_one"):
    return browser.transition(record, run, version, bars, action, payload or {}, request, AT)


def test_browser_preparation_uses_exact_native_engine_and_frozen_window():
    run, profile, version, bars, config = fixture()
    record = browser.prepare_record(
        run, profile, version, bars, config, "browser_origin", "principal_" + "1" * 32, AT
    )
    expected = normalize_config({**config, "startTime": 1000})
    assert record["config"] == expected
    assert record["state"] == initial_state(expected)
    assert record["window"] == {
        "from": 1000,
        "to": 1120,
        "count": 3,
        "firstAvailableAt": 1060,
        "lastAvailableAt": 1180,
    }
    assert record["manifest"]["bookId"] == "paper:1"


def test_actual_fills_journal_and_report_are_exact_and_do_not_read_future_prices():
    run, version, bars, record = prepared()
    record = step(record, run, version, bars, "start")
    record = step(
        record,
        run,
        version,
        bars,
        "order",
        {"side": "buy", "orderType": "market", "quantity": "1"},
        "entry_request",
    )
    assert record["state"]["fills"] == []
    assert browser.project_trades(record, [], AT) == []
    before = deepcopy(record["state"])
    record = step(record, run, version, bars, "advance", {"count": 1})
    native_bars, _ = browser.market_window(version, run, bars)
    native, _ = advance_bar(record["config"], before, native_bars[0])
    assert record["state"] == native
    assert record["state"]["positions"][0]["entryPrice"] == "100"
    position = record["state"]["positions"][0]["id"]
    record = step(
        record,
        run,
        version,
        bars,
        "close",
        {"positionId": position, "quantity": "1"},
        "exit_request",
    )
    assert record["state"]["positions"][0]["status"] == "open"
    record = step(record, run, version, bars, "advance", {"count": 1})
    projected = browser.project_trades(record, [], AT)
    assert len(projected) == 1
    assert projected[0]["result"] == "Win"
    assert projected[0]["amounts"]["netPnl"] == "3"
    assert projected[0]["amounts"]["commission"] == "2"
    report = browser.report(record, run)
    assert (
        next(row["value"] for row in report["metrics"] if row["metricId"] == "realized_net") == "3"
    )
    assert report["summary"]["cash"] == "10003"
    assert report["coverage"]["observedCount"] == 2
    assert report["summary"]["closedPositions"] == 1
    projected[0]["technicalNotes"] = "Preserve this review"
    projected[0]["reviewRevision"] = 3
    assert (
        browser.project_trades(record, projected, AT)[0]["technicalNotes"] == "Preserve this review"
    )
    assert browser.project_trades(record, projected, AT)[0]["reviewRevision"] == 3


def test_unconfirmed_import_tail_never_becomes_a_fill_event():
    run, profile, version, bars, config = fixture()
    version["createdAt"] = "1970-01-01T00:19:00Z"
    record = browser.prepare_record(run, profile, version, bars, config, "origin", "owner", AT)
    assert record["window"]["count"] == 2
    assert record["window"]["lastAvailableAt"] == 1120


def test_finish_preserves_open_exposure_and_rejects_later_orders():
    run, version, bars, record = prepared()
    record = step(record, run, version, bars, "start")
    record = step(
        record, run, version, bars, "order", {"side": "buy", "orderType": "market", "quantity": "1"}
    )
    record = step(record, run, version, bars, "advance", {"count": 1})
    finished = step(record, run, version, bars, "finish")
    assert finished["state"]["positions"][0]["status"] == "open"
    assert len(finished["state"]["fills"]) == 1
    with pytest.raises(PaperEngineError, match="paper.finished"):
        step(finished, run, version, bars, "start")


def test_source_change_and_corrupt_checkpoint_are_refused():
    run, version, bars, record = prepared()
    changed = {**version, "checksum": "b" * 64}
    with pytest.raises(PaperEngineError, match="paper.source_mismatch"):
        step(record, run, changed, bars, "start")
    record["state"]["asOf"] = 999
    with pytest.raises(PaperEngineError, match="paper.checkpoint_source_mismatch"):
        step(record, run, version, bars, "start")


def test_a_restored_record_cannot_project_into_another_portfolio_or_book():
    run, version, bars, record = prepared()
    wrong = deepcopy(record)
    wrong["profileId"] = 2
    with pytest.raises(PaperEngineError, match="paper.projection_scope_mismatch"):
        step(wrong, run, version, bars, "start")
    wrong = deepcopy(record)
    wrong["manifest"]["bookId"] = "paper:2"
    with pytest.raises(PaperEngineError, match="paper.projection_scope_mismatch"):
        browser.report(wrong, run)


def test_branch_keeps_parent_exposure_separate_and_starts_at_observed_candle():
    run, profile, version, bars, config = fixture()
    parent = {"runId": 1, "cursorIndex": 1, "asOf": 1120}
    child = {**run, "id": 2, "name": "Child"}
    record = browser.prepare_record(
        child, profile, version, bars, config, "origin", "owner", AT, parent, 1060
    )
    assert record["window"]["from"] == 1060
    assert record["state"]["cursor"] == 0
    assert record["state"]["asOf"] == 1120
    assert record["state"]["positions"] == []
    assert record["manifest"]["bookId"] == "paper:2"
    assert record["parent"] == parent


def test_empty_reports_do_not_claim_win_rate_or_combined_equity():
    run, _, _, record = prepared()
    report = browser.report(record, run)
    win = next(row for row in report["metrics"] if row["metricId"] == "win_rate")
    assert win["unavailableReason"] == "empty_sample"
    assert "value" not in win
    comparison = browser.compare([report])
    assert comparison["combinedEquity"] is None
    assert comparison["combinedEquityUnavailableReason"] == "independent_accounts"


def test_restore_invalidates_old_commands_without_changing_the_financial_state():
    _, _, _, record = prepared()
    restored = browser.refresh_record(record, 50, AT)
    assert restored["revision"] == restored["checkpoint"]["revision"] == 50
    assert restored["checkpoint"]["id"] != record["checkpoint"]["id"]
    assert restored["checkpoint"]["stateChecksum"] == record["checkpoint"]["stateChecksum"]
    assert restored["state"] == record["state"]
    assert restored["manifest"] == record["manifest"]
    with pytest.raises(PaperEngineError, match="paper.invalid_revision"):
        browser.refresh_record(restored, 49, AT)


@pytest.mark.parametrize("timezone", ["UTC", "America/New_York"])
def test_browser_candle_availability_matches_the_installed_engine_calendar(timezone):
    from services.paper_market import market_window as installed_market_window

    run, _, version, bars, _ = fixture()
    version["metadata"]["calendar"] = {
        "id": "declared",
        "timezone": timezone,
        "sessions": [{"weekdays": list(range(7)), "open": "00:00", "close": "23:59"}],
        "exceptions": {},
    }
    bars[2]["timestamp"] += 60
    version["end"] += 60
    assert browser.market_window(version, run, bars) == installed_market_window(version, run, bars)
