# Chartly: gráficos de trading, backtesting manual y diario de operaciones

[English](../../README.md) · **Español** · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português](README.pt-BR.md) · [हिन्दी](README.hi.md) · [简体中文](README.zh-CN.md) · [日本語](README.ja.md)

Chartly es un espacio de trabajo de código abierto para analizar mercados, practicar estrategias con velas históricas y revisar operaciones en un diario. Abre [la web de Chartly](https://chartly-site.vercel.app/) y elige **Open workspace**: la edición de navegador no necesita instalación ni registro. La página de presentación y el producto son el mismo proyecto.

Tus diarios, velas importadas, diseños y sesiones simuladas se guardan localmente en IndexedDB. Los motores Python existentes para los datos y el paper trading se ejecutan en tu navegador mediante Pyodide y un Web Worker.

![Gráfico de Chartly con velas, EMA, RSI y una entrada de ejemplo](../../frontend/public/images/product/chartly-landing-chart.png)

## Qué puedes hacer

- **Análisis técnico:** cambia de símbolo, temporalidad o fuente de datos; combina indicadores y guarda dibujos y distribuciones de gráficos.
- **Backtesting manual y paper trading:** importa tu historial de velas, avanza sin ver el futuro y prueba entradas y salidas con capital inicial, spread, deslizamiento y comisiones configurables. Revisa el informe de cada sesión.
- **Diario de trading:** registra operaciones manuales o importa un CSV, adjunta capturas y compara las carteras que selecciones. Cada cuenta conserva su propio libro.
- **MetaTrader 5, con el motor local opcional:** conecta un terminal de Windows abierto y con la sesión iniciada desde el mismo equipo que ejecuta el conector. La web pública no accede directamente al terminal; los datos y las órdenes disponibles dependen de los permisos de la cuenta.
- **Automatización y asistente de IA, con el motor local opcional:** configura los disparadores de Flow y un proveedor de modelos para el agente conversacional. Necesitan sus servicios y permisos; no se ejecutan directamente en la edición de navegador alojada.

La configuración de cuentas de destino no constituye por sí sola un copiador de operaciones activo. No se promete copia universal entre brokers ni compatibilidad con todos los instrumentos.

## Tus datos y tu instalación

La edición de navegador mantiene tu espacio de trabajo en tu propio dispositivo, sin una cuenta de Chartly. Otro navegador, perfil u origen web tiene un almacenamiento distinto. Descarga una copia JSON en **Storage & recovery** antes de borrar los datos del sitio o cambiar de equipo.

El primer cálculo Python descarga su entorno y los datos de mercado públicos se solicitan al proveedor que elijas. En la instalación local opcional, las conexiones a brokers o modelos de IA envían las solicitudes o el contexto necesarios a esos proveedores. La [guía de instalación](../../install/README.md) explica cómo usar esos servicios locales y sus requisitos.

## Primeros pasos

Abre [Chartly](https://chartly-site.vercel.app/), entra en **Workspace**, importa tus velas en **Data Library** y revisa su zona horaria y cobertura. Crea un **Replay project**, elige el historial guardado y abre su gráfico para preparar una sesión simulada. Para MT5, Flow o el agente de IA, consulta la [instalación local opcional](../../install/README.md).

[Sitio web](https://chartly-site.vercel.app/) · [Guía del usuario](../userguide/README.md) · [Indicadores personalizados](../custom-indicators.md) · [Contribuir](../../CONTRIBUTING.md)

Documentación técnica principal en inglés. Distribuido bajo [AGPL-3.0](../../License.md); consulta los [avisos de origen y licencias](../../NOTICE.md).
