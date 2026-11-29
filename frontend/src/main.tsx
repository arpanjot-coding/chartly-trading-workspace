import { StrictMode } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import './index.css'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { installBrowserNetworkPolicy } from '@/lib/browser/networkPolicy'
import { isBrowserRuntime } from '@/lib/browser/runtime'
import { installGlobalErrorReporter } from '@/utils/errorReporter'
import App from './App.tsx'

installBrowserNetworkPolicy()
if (!isBrowserRuntime()) installGlobalErrorReporter()

const root = document.getElementById('root')!
const app = (
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
)

if (root.dataset.prerendered === 'true') {
  hydrateRoot(root, app)
} else {
  createRoot(root).render(app)
}
