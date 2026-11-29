# Chartly: gráficos de trading, backtesting manual e diário de operações

[English](../../README.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · **Português** · [हिन्दी](README.hi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

O Chartly é um ambiente de código aberto para analisar mercados, testar estratégias manualmente com candles históricos e revisar operações em um diário. Abra o [site do Chartly](https://chartly-site.vercel.app/) e escolha **Open workspace**: a edição para navegador não exige instalação nem cadastro. A página de apresentação e o produto fazem parte do mesmo projeto.

Seus diários, candles importados, layouts e sessões simuladas ficam no seu dispositivo, em IndexedDB. Os motores Python existentes para dados e paper trading são executados no navegador com Pyodide, em um Web Worker.

![Gráfico do Chartly com candles, EMA, RSI e exemplo de entrada](../../frontend/public/images/product/chartly-landing-chart.png)

## Recursos

- **Análise técnica:** alterne ativos, períodos e fontes de dados, combine indicadores e salve desenhos e layouts de gráficos.
- **Backtesting manual e paper trading:** importe seu histórico, avance candle a candle e simule entradas e saídas com saldo inicial, spread, slippage e taxas configuráveis. Cada sessão tem seu próprio relatório.
- **Diário de trading:** registre operações manualmente ou importe um CSV, anexe capturas e compare apenas as carteiras selecionadas. Cada conta mantém seu próprio livro.
- **MetaTrader 5, com o motor local opcional:** conecte um terminal do Windows aberto e autenticado no mesmo computador do conector. O site público não acessa o terminal diretamente; os dados e as ordens disponíveis dependem das permissões da conta.
- **Automação e assistente de IA, com o motor local opcional:** configure o Flow e um provedor de modelos para o agente de chat. São necessários os serviços e as permissões correspondentes; esses recursos não são executados diretamente na edição para navegador hospedada.

Salvar configurações de contas de destino não inicia um copiador de operações. Não há promessa de cópia universal entre corretoras nem de suporte a todos os instrumentos.

## Seus dados e sua instalação

A edição para navegador mantém seu ambiente no seu próprio dispositivo, sem uma conta Chartly. Outro navegador, perfil ou origem do site usa um armazenamento separado. Baixe um backup JSON em **Storage & recovery** antes de apagar os dados do site ou trocar de computador.

O primeiro cálculo Python baixa seu ambiente de execução, e os dados públicos de mercado são solicitados ao provedor escolhido. Na instalação local opcional, integrações com corretoras e modelos de IA enviam a esses provedores as solicitações ou o contexto necessários. O [guia de instalação](../../install/README.md) explica esses serviços locais e seus requisitos.

## Comece aqui

Abra o [Chartly](https://chartly-site.vercel.app/), entre no **Workspace**, importe candles na **Data Library** e revise o fuso horário e a cobertura. Crie um **Replay project**, selecione o histórico salvo e abra o gráfico para preparar uma sessão simulada. Para MT5, Flow ou o agente de IA, consulte a [instalação local opcional](../../install/README.md).

[Site](https://chartly-site.vercel.app/) · [Guia do usuário](../userguide/README.md) · [Indicadores personalizados](../custom-indicators.md) · [Contribuir](../../CONTRIBUTING.md)

A documentação técnica de referência está em inglês. Distribuído sob a [AGPL-3.0](../../License.md); consulte os [avisos de origem e licença](../../NOTICE.md).
