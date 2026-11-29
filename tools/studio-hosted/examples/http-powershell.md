# StrudelAI hosted Studio API — ejemplo HTTP (PowerShell)

Para personas o modelos sin herramientas MCP. Tres llamadas: leer el bajo, proponer
un borrador y consultar su estado. Contrato v1: prefijo `/api/studio/v1`, sobre
`{ok:true,result}` / `{ok:false,error:{code,message}}`.

## Antes de empezar

Empareja primero (ver README): la respuesta de emparejamiento te da el token del
cliente y el `sessionId`. El token es un secreto: va **solo** en la variable de
entorno del proceso, nunca en archivos, URLs, historial ni capturas. El
`sessionId` no es secreto y puede ir en la URL.

```powershell
$env:STUDIO_HOSTED_SESSION = "<sessionId>"
# El token ya debe existir en $env:STUDIO_HOSTED_TOKEN (defínelo en tu shell;
# no lo escribas en este archivo ni en ningún comando).
```

## Llamadas

```powershell
$base = "http://127.0.0.1:43762/api/studio/v1"   # en el servidor real: https://<host-alojado>/api/studio/v1
$headers = @{ Authorization = "Bearer $env:STUDIO_HOSTED_TOKEN" }

# 1) Leer el proyecto y tomar la revisión y el bajo actuales
$project = Invoke-RestMethod -Method Get -Uri "$base/sessions/$env:STUDIO_HOSTED_SESSION/project" -Headers $headers
$revision = $project.result.revision
"Bajo actual: $($project.result.tracks.bass) (revision $revision)"

# 2) Proponer el borrador (edita "source" en draft-proposal.json; este ejemplo vive
#    en la carpeta examples/ junto a ese archivo)
$draft = Get-Content -Raw ./draft-proposal.json | ConvertFrom-Json
$draft.baseRevision = $revision    # siempre la revisión que acabas de leer
$receipt = Invoke-RestMethod -Method Post -Uri "$base/sessions/$env:STUDIO_HOSTED_SESSION/drafts" `
    -Headers $headers -ContentType "application/json; charset=utf-8" `
    -Body ($draft | ConvertTo-Json -Compress)
"Recibo: $($receipt.result.status)"    # pending — nunca significa aplicado

# 3) Consultar el estado del borrador
$poll = Invoke-RestMethod -Method Get `
    -Uri "$base/sessions/$env:STUDIO_HOSTED_SESSION/requests/$($draft.requestId)" `
    -Headers $headers
"Estado: $($poll.result.status)"    # pending | staged | rejected | expired
```

## Notas del contrato

- Reintentar el mismo `requestId` con el mismo payload es seguro (el servidor
  deduplica); reutilizar el `requestId` con otro payload da `409 request_conflict`.
- Una `baseRevision` distinta de la revisión actual da `409 revision_conflict`.
- `staged` NO es aplicado. Para confirmarlo, vuelve a leer el proyecto: la revisión
  debe haber avanzado y `tracks.bass` debe coincidir con tu `source`.
- Las rutas IDE no aceptan cabecera `Origin` (`403 invalid_origin`).
- `Invoke-RestMethod` lanza excepciones en 4xx/5xx: envuelve las llamadas en
  try/catch y lee `$_.ErrorDetails.Message` para ver el sobre
  `{ok:false,error:{code,message}}`.
