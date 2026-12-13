/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_ENGINE?: 'ts' | 'http' | 'pyodide'
  readonly VITE_API_BASE?: string
}
