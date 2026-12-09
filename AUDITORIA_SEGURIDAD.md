# Auditoría de Seguridad y Pruebas de Estrés

**Proyecto:** Sistema de Gestión Académica (`frontend/proxy.js`, `frontend/frontend/*`, `servidor/message.json`)  
**Fecha:** 2026-12-09  
**Alcance:** Análisis estático de código fuente y pruebas controladas de carga/límites en entorno local (`http://localhost:8080` → `http://127.0.0.1:3000`).

---

## 1. Resumen Ejecutivo

La aplicación funciona correctamente para uso académico local en un solo usuario, e implementa buenas prácticas básicas en el cliente como el escape de HTML (`esc` en `frontend/frontend/app.js`) y la verificación de ruta base para archivos estáticos (`frontend/proxy.js`).

Sin embargo, **presenta debilidades críticas de seguridad y disponibilidad** si se expone mediante un túnel (`frontend/proxy.js` línea 7) o en red local:
- **No existe autenticación ni control de acceso** sobre la API ni sobre los datos personales almacenados.
- **Toda la validación reside en el navegador**, por lo que cualquier petición directa al proxy o a `json-server` puede saltarse las reglas de negocio e integridad referencial.
- **Bajo estrés de concurrencia (500 peticiones simultáneas)**, el sistema empieza a rechazar conexiones (`18` errores `ECONNREFUSED`) y la latencia máxima sube hasta **`5477.12 ms`**.
- **Un cuerpo JSON malformado en `POST` genera HTTP `500`** en lugar de `400 Bad Request`.

---

## 2. Resultados de Pruebas de Estrés y Límites (Medición Real)

Las pruebas se ejecutaron localmente contra `node proxy.js` (puerto `8080`) conectado a `npx json-server message.json --port 3000`, sin alterar la base de datos.

### 2.1 Pruebas de Concurrencia (Ráfagas HTTP GET)

| Prueba | Peticiones simultáneas | Códigos / Errores | Promedio (ms) | Mínimo (ms) | p95 (ms) | Máximo (ms) |
| :--- | :---: | :--- | ---: | ---: | ---: | ---: |
| `Burst_25_API` (`GET /api/aprendices`) | 25 | `200`: 25 | 337.26 | 140.27 | 381.96 | 386.23 |
| `Burst_100_API` (`GET /api/aprendices`) | 100 | `200`: 100 | 1041.83 | 486.87 | 1302.34 | 1310.09 |
| `Burst_250_Mixed` (6 endpoints + estáticos) | 250 | `200`: 250 | 1078.45 | 556.79 | 1567.97 | 1583.99 |
| `Burst_500_API` (`GET /api/aprendices`) | 500 | `200`: **482**, `ECONNREFUSED`: **18** | **3426.24** | 1270.54 | **5437.35** | **5477.12** |

**Conclusiones de estrés:**
1. Al pasar de 25 a 100 peticiones simultáneas, la latencia promedio se multiplica por **3x** (~337 ms → ~1042 ms).
2. A partir de **500 conexiones simultáneas**, la cola de sockets/puertos efímeros entre `proxy.js` y `json-server` se satura, provocando rechazos de conexión (`ECONNREFUSED`, 3.6% de fallo) y tiempos de respuesta superiores a **5.4 segundos**.
3. `proxy.js` abre una conexión TCP nueva por cada solicitud (`http.request` sin `http.Agent({ keepAlive: true })`) y no implementa limitación de tasa (*rate limiting*).

### 2.2 Pruebas de Límites y Validación de Entradas

| Prueba | Petición evaluada | Estado observado | Diagnóstico |
| :--- | :--- | :---: | :--- |
| `NotFound_404` | `GET /api/aprendices/999999` | `404` (18.7 ms) | Correcto; recurso inexistente manejado sin caída. |
| `BackslashTraversal` | `GET /..%5Cproxy.js` | `403` (23.8 ms) | Bloqueado por la validación `archivo.startsWith(CARPETA + path.sep)` en `proxy.js`. |
| `BadPercentEncoding` | `GET /%E0%A4%A` | `400` (5.6 ms) | Capturado por el `try/catch` de `decodeURIComponent` en `proxy.js`. |
| `ProxyRootDirect` | `GET /proxy.js` | `404` (10.6 ms) | Protegido porque `CARPETA` apunta a `frontend/frontend`. |
| `DoubleSlashApi` | `GET /api//aprendices` | `404` (25.1 ms) | No coincide con ruta de colección válida en `json-server`. |
| `InvalidJsonPost` | `POST /api/aprendices` con cuerpo no JSON | **`500`** (23.0 ms) | **Fallo de validación:** debería devolver `400 Bad Request`, no `500 Internal Server Error`. |

---

## 3. Catálogo de Vulnerabilidades y Puntos Débiles

### [V-01] Crítica — API abierta sin autenticación, autorización ni restricción de métodos
- **Ubicación:** `frontend/proxy.js` (líneas 31-48 y 70)
- **Descripción:** Cualquier petición que comience con `/api/` se reenvía directamente a `json-server` sin validar sesión, token ni rol. Adicionalmente, `listen(PUERTO)` sin especificar `"127.0.0.1"` expone el puerto `8080` en todas las interfaces de red, y el comentario de línea 7 indica uso con túnel externo.
- **Impacto:** Lectura, modificación o borrado total de las 6 colecciones (`programas`, `aprendices`, `instructores`, `cursos`, `matriculas`, `calificaciones`) por cualquier tercero con acceso al puerto o al túnel.
- **Remediación recomendada:**
  - Enlazar `proxy.js` a `127.0.0.1` cuando sea uso local (`server.listen(PUERTO, "127.0.0.1")`).
  - Exigir autenticación (por ejemplo, token/sesión HMAC o JWT) antes de reenviar peticiones a `/api/*`.
  - Implementar lista blanca (*allowlist*) de rutas y métodos HTTP permitidos en el proxy (por ejemplo, bloquear `PUT /:recurso` masivo sin ID).

### [V-02] Alta — Validación exclusivamente en el cliente e integridad referencial frágil
- **Ubicación:** `frontend/frontend/app.js` (líneas 447-511 y 552-562)
- **Descripción:** Todas las reglas (formatos, largos, unicidad de `documento` y `correo`, rangos de `nota`, fechas y verificación de `dependencias` antes de `DELETE`) se ejecutan únicamente en JavaScript del navegador.
- **Impacto:**
  - Un cliente directo contra `/api/*` puede insertar documentos duplicados, notas fuera de rango (`-10` o `99`), campos arbitrarios (*Mass Assignment*) o eliminar un aprendiz/curso que tiene matrículas y calificaciones activas, dejando registros huérfanos en `servidor/message.json`.
- **Remediación recomendada:**
  - Agregar validación de esquemas en el servidor o en `proxy.js` antes de reenviar `POST`, `PUT` y `PATCH` (por ejemplo, validando campos permitidos, tipos, longitudes y unicidad).
  - Validar integridad referencial en el servidor antes de ejecutar `DELETE`.

### [V-03] Alta — Ausencia de límite de tamaño de petición, *timeouts* y limpieza de sockets
- **Ubicación:** `frontend/proxy.js` (líneas 28-48)
- **Descripción:** `req.pipe(destino)` reenvía cuerpos sin límite de bytes (`Content-Length` / flujo). No se configuran `server.requestTimeout`, `server.headersTimeout`, `destino.setTimeout(...)` ni manejadores `req.on("aborted")` / `res.on("close")` para destruir la conexión hacia `json-server`.
- **Impacto:** Posible agotamiento de memoria, bloqueo de escritura en disco sobre `servidor/message.json` con cargas grandes, o agotamiento de descriptores/sockets mediante conexiones lentas (*Slowloris*).
- **Remediación recomendada:**
  - Limitar el tamaño máximo del cuerpo en `proxy.js` (ej. `64 KB` para JSON; devolver `413 Payload Too Large` si excede).
  - Configurar `server.requestTimeout`, `server.headersTimeout` y `destino.setTimeout(5000)` devolviendo `504 Gateway Timeout`.
  - Destruir `destino` si el cliente cierra la conexión prematuramente (`req.on("aborted", () => destino.destroy())`).

### [V-04] Alta — Saturación bajo ráfagas de concurrencia y cuello de botella en persistencia
- **Ubicación:** `frontend/proxy.js` (línea 32) y `servidor/message.json`
- **Descripción:** En `Burst_500_API` se observaron **18 fallos `ECONNREFUSED`** y latencias de hasta **5.48 s**. Además, `json-server` lee y reescribe todo `message.json` en cada operación de escritura, y la carga inicial del cliente (`cargarDatos` en `app.js:227-237`) dispara 6 `fetch` en paralelo cada vez que se recarga o guarda un registro.
- **Impacto:** Degradación severa de rendimiento y rechazo de peticiones legítimas ante picos de tráfico o uso simultáneo de varios usuarios.
- **Remediación recomendada:**
  - Reutilizar conexiones hacia `127.0.0.1:3000` usando un `http.Agent({ keepAlive: true, maxSockets: 50 })`.
  - Implementar *rate limiting* por IP en `proxy.js` (devolver `429 Too Many Requests` con `Retry-After`).
  - Cachear o recargar únicamente la colección modificada en `app.js` en lugar de consultar las 6 colecciones tras cada operación.
  - Para producción real, migrar de `json-server` (archivo plano) a una base de datos transaccional (SQLite/PostgreSQL).

### [V-05] Media — Manejo inadecuado de JSON malformado (HTTP `500` en lugar de `400`)
- **Ubicación:** Flujo `POST /api/aprendices` (`frontend/proxy.js` → `json-server`)
- **Descripción:** Durante la prueba `InvalidJsonPost`, enviar un cuerpo inválido con `Content-Type: application/json` produjo una respuesta **HTTP `500`** en lugar de `400 Bad Request`.
- **Impacto:** Un cliente con datos corruptos provoca excepciones no controladas en el servidor y puede filtrar detalles internos en mensajes de error.
- **Remediación recomendada:**
  - Validar y parsear el JSON entrante dentro de `proxy.js` (con `try/catch` y límite de tamaño) antes de reenviarlo, devolviendo `400 Bad Request` con mensaje genérico si el JSON es inválido.

### [V-06] Media — Exposición de Información Personal Identificable (PII) sin controles
- **Ubicación:** `servidor/message.json` y `GET /api/aprendices`, `GET /api/instructores`
- **Descripción:** Se almacenan y devuelven en texto claro datos sensibles como documento de identidad, correo electrónico, teléfono y fecha de nacimiento (`aprendices`), sin paginación forzada ni control de acceso.
- **Impacto:** Divulgación masiva de datos personales con una sola consulta `GET /api/aprendices`.
- **Remediación recomendada:**
  - Restringir acceso mediante autenticación por rol.
  - Implementar paginación obligatoria y proyección de campos mínimos necesarios en listados.

### [V-07] Media — Condición de carrera (*TOCTOU*) en validación de unicidad
- **Ubicación:** `frontend/frontend/app.js` (líneas 523-535)
- **Descripción:** El cliente ejecuta `await cargarDatos()`, valida duplicados en memoria (`validar(...)`) y luego envía `POST`. Entre el `GET` y el `POST` existe una ventana temporal donde dos peticiones concurrentes pueden pasar la validación con el mismo `documento` o `correo`.
- **Impacto:** Registros duplicados en `servidor/message.json` bajo envíos simultáneos.
- **Remediación recomendada:**
  - Hacer cumplir la restricción de unicidad de forma atómica en el servidor antes de persistir (devolviendo `409 Conflict` si ya existe).

### [V-08] Media — Ausencia de cabeceras de seguridad HTTP y carga de fuentes externas sin SRI
- **Ubicación:** `frontend/proxy.js` (líneas 63-66) y `frontend/frontend/index.html` (líneas 7-9)
- **Descripción:** Las respuestas estáticas y de API no incluyen cabeceras defensivas (`X-Content-Type-Options`, `X-Frame-Options`, `Content-Security-Policy`, `Referrer-Policy`). Además, `index.html` carga hojas de estilo externas desde `fonts.googleapis.com`.
- **Impacto:** Menor defensa en profundidad frente a *clickjacking*, *MIME-sniffing* o inyección de recursos.
- **Remediación recomendada:**
  - Añadir cabeceras estándar en `proxy.js`: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, y una `Content-Security-Policy` acorde al origen de fuentes y scripts.

### [V-09] Baja — Reenvío sin filtro de cabeceras del cliente y CORS permisivo en `json-server`
- **Ubicación:** `frontend/proxy.js` (línea 38) y `json-server` en puerto `3000`
- **Descripción:** `proxy.js` reenvía `{ ...req.headers }` sin filtrar cabeceras sensibles o de salto (*hop-by-hop* / `cookie` / `authorization` si existieran). Por otro lado, `json-server` en `localhost:3000` responde con CORS habilitado, permitiendo peticiones desde otros orígenes en el mismo equipo si el usuario visita sitios maliciosos mientras el servidor local está encendido.
- **Remediación recomendada:**
  - Filtrar explícitamente las cabeceras reenviadas en `proxy.js` (solo `content-type`, `accept`, etc.).
  - Evitar exponer el puerto `3000` y restringir CORS únicamente al origen del frontend.

### [V-10] Positivo — Controles que ya funcionan correctamente
- **Escape de HTML (`esc` en `app.js:4-5`):** Previene inyección HTML/XSS básica al renderizar nombres, correos y observaciones en tablas.
- **Control de *Path Traversal* (`proxy.js:58-59`):** Bloqueó con `403` la prueba `BackslashTraversal` (`/..%5Cproxy.js`).
- **Control de codificación URL inválida (`proxy.js:52-56`):** Respondió `400` ante `GET /%E0%A4%A`.

---

## 4. Plan de Mejora Sugerido (Priorizado)

1. **Inmediato (Estabilidad y Estrés en `proxy.js`):**
   - Agregar `http.Agent({ keepAlive: true, maxSockets: 50 })`.
   - Configurar *timeouts* (`requestTimeout`, `destino.setTimeout`) y limpieza de sockets abortados.
   - Limitar tamaño máximo del body (`64 KB`) y validar JSON devolviendo `400` en lugar de `500`.
   - Añadir *rate limiting* básico por IP.
2. **Corto plazo (Seguridad de Datos y Reglas en Servidor):**
   - Implementar lista blanca de rutas/métodos en `proxy.js`.
   - Validar esquema de campos, tipos, unicidad (`409 Conflict`) e integridad referencial en el servidor.
   - Añadir cabeceras de seguridad HTTP (`nosniff`, `X-Frame-Options`, `CSP`).
3. **Mediano plazo (Producción / Exposición externa):**
   - Incorporar autenticación basada en sesión o token antes de exponer vía túnel o red.
   - Reemplazar `json-server` (archivo JSON plano) por un backend con base de datos real (SQLite/PostgreSQL).

---

## 5. Verificación Posterior al Endurecimiento (`frontend/proxy.js` + `frontend/seguridad-api.js`)

Se implementaron las mitigaciones de disponibilidad, validación en servidor y cabeceras HTTP en [proxy.js](frontend/proxy.js) y [seguridad-api.js](frontend/seguridad-api.js):

| Control / Prueba | Antes | Después | Estado |
| :--- | :--- | :--- | :---: |
| `Burst_25_API` | Promedio `337.26 ms` (`25` x `200`) | Promedio `200.58 ms` (`25` x `200`) | Mejorado |
| `Burst_100_API` | Promedio `1041.83 ms` (`100` x `200`) | Promedio `727.69 ms` (`100` x `200`) | Mejorado |
| `Burst_500_API` | `482` x `200`, **`18` `ECONNREFUSED`** (máx. `5477.12 ms`) | `0` `ECONNREFUSED`; `429 Too Many Requests` controla el exceso (máx. `2996.31 ms`) | Mitigado |
| `InvalidJsonPost` | HTTP `500` | HTTP `400` (`{"error":"JSON malformado."}`) | Corregido |
| `OversizedBody` (`> 64 KB`) | Sin límite | HTTP `413 Payload Too Large` (con `Content-Length` y *chunked*) | Corregido |
| `MassPut` (`PUT /api/aprendices`) | Permitido por `json-server` | HTTP `405 Method Not Allowed` | Corregido |
| `DuplicateDoc` / `DeleteDependent` | Permitido directo en API | HTTP `409 Conflict` con cola serializada anti-*TOCTOU* | Corregido |
| Anti-*Mass Assignment* (`rolAdmin: true`) | Guardado en `message.json` | Campo no permitido filtrado antes de persistir | Corregido |
| Cabeceras HTTP (`GET /`) | Sin cabeceras defensivas | `nosniff`, `DENY`, `no-referrer`, `Content-Security-Policy` | Corregido |
| Enlace de red por defecto | `0.0.0.0:8080` | `127.0.0.1:8080` (configurable vía `HOST`) | Corregido |

> **Nota pendiente:** La autenticación de usuarios (V-01) y el cifrado TLS/HTTPS (V-06) quedan pendientes si en el futuro se publica el proyecto fuera de `localhost`.
