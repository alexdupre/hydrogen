---
'@shopify/cli-hydrogen': patch
'@shopify/create-hydrogen': patch
---

Use the existing TypeScript parser for Hydrogen setup and Vite dependency optimization instead of requiring a platform-specific `@ast-grep/napi` binary.
