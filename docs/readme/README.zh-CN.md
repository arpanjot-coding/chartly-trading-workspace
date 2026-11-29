# Chartly：交易图表、手动回测与交易日志

[English](../../README.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [हिन्दी](README.hi.md) · **简体中文** · [日本語](README.ja.md)

Chartly 是一款开源交易工作台，可用于市场分析、基于历史 K 线的手动策略回测，以及交易记录复盘。打开 [Chartly 网站](https://chartly-site.vercel.app/)，选择 **Open workspace**，即可使用无需安装或注册的浏览器版。产品介绍页与实际工作台属于同一个项目。

交易日志、导入的 K 线、图表布局与模拟交易会话保存在你设备上的 IndexedDB 中。现有的数据处理和模拟交易 Python 引擎通过 Pyodide 在浏览器的 Web Worker 中运行。

![Chartly K 线图，包含 EMA、RSI 和示例入场标记](../../frontend/public/images/product/chartly-landing-chart.png)

## 主要功能

- **技术分析：**切换交易品种、周期和数据源，组合使用指标，保存绘图与多图布局。
- **手动回测与模拟交易：**导入自己的历史行情，逐根推进 K 线，不提前查看未来数据。设置初始资金、点差、滑点和手续费，模拟进出场，并查看每次运行的独立报告。
- **交易日志：**手动录入交易或导入 CSV，添加截图，只对选定的投资组合进行汇总分析。每个账户保留自己的账本。
- **可选本地引擎中的 MetaTrader 5：**通过连接器，连接同一台 Windows 电脑上已打开并登录的终端。公开网站不会直接访问桌面终端；可用数据和订单取决于账户权限。
- **可选本地引擎中的工作流与 AI 助手：**配置 Flow 和对话式智能体的模型服务商。这些功能需要相应服务与权限，不会直接在托管的浏览器版中运行。

保存目标账户配置并不会自动启动跟单程序。Chartly 不承诺支持所有券商之间的通用跟单，也不承诺支持所有交易品种。

## 数据与隐私

浏览器版将工作台数据保存在你自己的设备上，无需 Chartly 账户。不同浏览器、浏览器配置文件和网站来源各有独立的存储空间。清除网站数据或更换电脑前，请在 **Storage & recovery** 下载 JSON 备份。

首次 Python 计算会下载运行环境；公共行情请求会发送给你选择的数据提供商。在可选的本地安装中，券商与 AI 模型集成也会向相应提供商发送所需请求或上下文。[安装指南](../../install/README.md)说明了这些本地服务及其运行要求。

## 开始使用

打开 [Chartly](https://chartly-site.vercel.app/) 并进入 **Workspace**，在 **Data Library** 导入 K 线，确认时区与数据覆盖范围。创建 **Replay project**，选择已保存的历史数据，再打开图表准备模拟交易会话。使用 MT5、Flow 或 AI 智能体时，请参阅[可选本地安装](../../install/README.md)。

[网站](https://chartly-site.vercel.app/) · [用户指南](../userguide/README.md) · [自定义指标](../custom-indicators.md) · [参与贡献](../../CONTRIBUTING.md)

主要技术文档以英文为准。项目采用 [AGPL-3.0](../../License.md) 许可证；另请阅读[来源与许可声明](../../NOTICE.md)。
