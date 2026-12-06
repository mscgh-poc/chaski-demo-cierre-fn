# Function local Chaski (H12.1)

Arquetipo serverless local con trigger HTTP (`/api/health`, `/api/enqueue`, `/api/processed`) y procesamiento de cola Storage Queue mediante **Azurite** (`mcr.microsoft.com/azure-storage/azurite:3.33.0`).

> Event Hubs, escalado administrado y facturación cloud son solo referencias conceptuales; no se implementan simulaciones ni dependencias de servicios de pago.

## Pruebas locales

```powershell
node --test test/function.test.mjs
```

## Ejecución con Azurite (Docker Desktop)

```powershell
docker compose up -d
Invoke-RestMethod http://127.0.0.1:7071/api/health
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:7071/api/enqueue -ContentType 'application/json' -Body '{"event":"order.created"}'
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:7071/api/poll
Invoke-RestMethod http://127.0.0.1:7071/api/processed
docker compose down
```
