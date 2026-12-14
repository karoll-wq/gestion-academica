# Documentación de Endpoints — API REST (Sprint 2)

**Proyecto:** Sistema de Gestión Académica (Proyecto #8 ADSO)  
**Versión de API:** `2.0.0`  
**URL Base Local:** `http://127.0.0.1:8080/api`  
**Formato de intercambio:** `application/json; charset=utf-8`

---

## 1. Autenticación y Seguridad

Todas las rutas bajo `/api/*` (excepto `/api/health`, `/api/auth/login` y `/api/auth/register`) requieren un token **JWT (HS256)** válido enviado en el encabezado HTTP:

```http
Authorization: Bearer <token_jwt>
```

- **Hash de contraseñas:** `scrypt` con sal aleatoria de 16 bytes por usuario (`crypto.scryptSync` + comparación en tiempo constante `crypto.timingSafeEqual`).
- **Expiración del token:** `8 horas` (`28800` segundos), configurable mediante `JWT_EXPIRACION_SEG`.
- **Revocación:** `POST /api/auth/logout` invalida de inmediato el identificador único (`jti`) del token.
- **Límites de protección:**
  - Payload JSON máximo: `64 KB` (`413 Payload Too Large`).
  - Rate limit general API: `150` peticiones / `10 s` por IP (`429 Too Many Requests`).
  - Rate limit Auth (`/api/auth/login` y `/api/auth/register`): `30` peticiones / `60 s` por IP (`429`).
  - Cola serializada de escritura en `proxy.js` para evitar condiciones de carrera (*TOCTOU*).

---

## 2. Matriz de Autorización por Roles (RBAC)

| Recurso | `admin` | `instructor` | `aprendiz` |
| :--- | :--- | :--- | :--- |
| `/api/programas` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | `GET` | `GET` |
| `/api/aprendices` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | `GET` | `GET` |
| `/api/instructores` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | `GET` | `GET` |
| `/api/cursos` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | `GET`, `POST`, `PUT`, `PATCH` | `GET` |
| `/api/matriculas` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | `GET`, `POST`, `PUT`, `PATCH` | `GET` |
| `/api/calificaciones` | `GET`, `POST`, `PUT`, `PATCH` *(DELETE: 405)* | `GET`, `POST`, `PUT`, `PATCH` *(DELETE: 405)* | `GET` |
| `/api/usuarios` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | *Sin acceso (`403`)* | *Sin acceso (`403`)* |
| `/api/reportes/academico` | `GET` | `GET` | `GET` |
| `?incluirEliminados=1` | Permitido | *Denegado (`403`)* | *Denegado (`403`)* |

### Cuentas de prueba iniciales (`servidor/message.json`)

| Rol | Correo | Contraseña |
| :--- | :--- | :--- |
| `admin` | `admin@sena.edu.co` | `Admin123!` |
| `instructor` | `carlos.ramirez@example.com` | `Instructor123!` |
| `aprendiz` | `juan.perez@example.com` | `Aprendiz123!` |

---

## 3. Endpoints de Salud y Autenticación

### `GET /api/health` *(Público)*
Verifica la disponibilidad del proxy y de la conexión con `json-server`.
- **Respuesta `200 OK`:**
```json
{
  "estado": "ok",
  "servicio": "Sistema de Gestión Académica API",
  "version": "2.0.0",
  "baseDatos": "conectada (json-server)",
  "colecciones": 7,
  "timestamp": "2026-12-14T08:50:00.000Z"
}
```

### `POST /api/auth/login` *(Público)*
Autentica un usuario activo y emite un JWT Bearer.
- **Body:**
```json
{
  "correo": "admin@sena.edu.co",
  "password": "Admin123!"
}
```
- **Respuesta `200 OK`:** Devuelve `{ token, tipo: "Bearer", expiraEn, usuario, permisos }` (sin `passwordHash`).
- **Errores:** `400` (campos faltantes), `401` (credenciales inválidas), `403` (cuenta inactiva), `429` (límite de intentos).

### `POST /api/auth/register` *(Público)*
Registra un nuevo usuario asignando obligatoriamente el rol `aprendiz` (previene escalación de privilegios).
- **Body:**
```json
{
  "nombre": "Laura Sofía Gómez",
  "correo": "laura.gomez@example.com",
  "password": "Password2026"
}
```
- **Respuesta `201 Created`:** Devuelve `{ token, tipo: "Bearer", expiraEn, usuario, permisos }`.
- **Errores:** `400` (validación de nombre/correo/contraseña), `409` (correo ya registrado).

### `GET /api/auth/me` *(Protegido)*
Devuelve el perfil actualizado y matriz de permisos del token en sesión.
- **Respuesta `200 OK`:** `{ usuario, permisos }`.

### `POST /api/auth/logout` *(Protegido)*
Revoca el `jti` del JWT actual en memoria.
- **Respuesta `200 OK`:** `{ "mensaje": "Sesión cerrada correctamente." }`.

---

## 4. Endpoints CRUD de Colecciones

Cada colección académica soporta:
- `GET /api/{coleccion}` — Lista registros activos (`eliminado !== true`). Con `?incluirEliminados=1` (solo `admin`) incluye registros con borrado suave.
- `GET /api/{coleccion}/:id` — Obtiene un registro activo (`404` si no existe o está eliminado).
- `POST /api/{coleccion}` — Crea un registro validando esquema, unicidad y llaves foráneas (`201 Created`).
- `PUT /api/{coleccion}/:id` — Reemplaza todos los campos permitidos de un registro activo (`200 OK`).
- `PATCH /api/{coleccion}/:id` — Actualiza parcialmente los campos enviados (`200 OK`).
- `DELETE /api/{coleccion}/:id` — Ejecuta **borrado suave** (`eliminado: true`, `eliminadoEn`, `eliminadoPor`) previa verificación de integridad referencial (`409 Conflict` si existen dependencias activas).

### 4.1 Programas (`/api/programas`)
- **Campos:** `nombre` (3–100), `codigo` (3–20, único, mayúsculas), `nivel` (`Tecnólogo` | `Técnico`), `duracion` (1–27 Técnico / 1–30 Tecnólogo), `estado` (`boolean`).
- **Dependencias bloqueantes al eliminar:** `cursos.programaId`, `aprendices.programaId`.

### 4.2 Aprendices (`/api/aprendices`)
- **Campos:** `tipoDocumento` (`CC`|`TI`|`CE`|`PPT`|`Pasaporte`), `documento` (único), `nombres`, `apellidos`, `correo` (único), `telefono` (10 dígitos), `fechaNacimiento` (14–100 años), `ciudad`, `programaId` (FK programa activo), `estado` (`Activo`|`Inactivo`).
- **Dependencias bloqueantes al eliminar:** `matriculas.aprendizId`.

### 4.3 Instructores (`/api/instructores`)
- **Campos:** `tipoDocumento`, `documento` (único), `nombres`, `apellidos`, `correo` (único), `especialidad` (3–100), `estado` (`boolean`).
- **Dependencias bloqueantes al eliminar:** `cursos.instructorId`.

### 4.4 Cursos (`/api/cursos`)
- **Campos:** `nombre` (único por programa), `descripcion` (5–255), `horas` (20–400), `programaId` (FK activo), `instructorId` (FK activo), `estado` (`Disponible`|`No disponible`).
- **Dependencias bloqueantes al eliminar:** `matriculas.cursoId`.

### 4.5 Matrículas (`/api/matriculas`)
- **Campos:** `aprendizId` (FK), `cursoId` (FK, par único con `aprendizId`), `fechaMatricula` (`2000-01-01` a hoy), `estado` (`Matriculado`|`Retirado`).
- **Reglas cruzadas:** Al crear o pasar a `Matriculado`, exige aprendiz `Activo` y curso `Disponible`.
- **Dependencias bloqueantes al eliminar:** `calificaciones.matriculaId`.

### 4.6 Calificaciones (`/api/calificaciones`)
- **Campos:** `matriculaId` (FK matrícula en estado `Matriculado`), `nota` (`0` a `5`, máx. 1 decimal), `fecha` (`>= fechaMatricula` y `<= hoy`), `observacion` (3–200).
- **Política especial:** `DELETE /api/calificaciones/:id` retorna **`405 Method Not Allowed`** para preservar la trazabilidad oficial del historial académico.

### 4.7 Usuarios (`/api/usuarios`) *(Solo `admin`)*
- **Campos:** `nombre`, `correo` (único), `password` (se almacena como `passwordHash`, nunca se devuelve), `rol` (`admin`|`instructor`|`aprendiz`), `estado` (`boolean`).
- **Reglas de protección:** Impide que el administrador en sesión se elimine a sí mismo (`409`) o elimine al último administrador activo (`409`).

---

## 5. Reportes Académicos

### `GET /api/reportes/academico` *(Protegido — todos los roles)*
Genera un resumen analítico calculado en tiempo real desde la base de datos:
- `totales`: conteo activo de las 6 colecciones académicas.
- `rendimiento`: `promedioGeneral`, `tasaAprobacionPorcentaje`, `totalAprobadas`, `totalEnRiesgo`.
- `aprendicesEnRiesgo`: detalle de calificaciones `< 3.0` con aprendiz, curso, nota, observación y fecha.
- `resumenCursos`: matriculados, número de calificaciones y promedio por curso.

---

## 6. Códigos de Estado HTTP

| Código | Significado | Caso de uso en la API |
| :---: | :--- | :--- |
| `200` | OK | Consulta, actualización, borrado suave, login o logout exitoso. |
| `201` | Created | Recurso o cuenta registrada correctamente. |
| `400` | Bad Request | JSON malformado, campos obligatorios faltantes, formatos o rangos inválidos. |
| `401` | Unauthorized | Falta token Bearer, firma inválida, token expirado o revocado. |
| `403` | Forbidden | Rol sin permisos RBAC para la operación o cuenta inactiva. |
| `404` | Not Found | Recurso inexistente o previamente marcado con borrado suave. |
| `405` | Method Not Allowed | Método HTTP no admitido (ej. `DELETE` en `/api/calificaciones/:id`). |
| `409` | Conflict | Valor único duplicado (`codigo`, `documento`, `correo`, matrícula repetida) o dependencias activas. |
| `413` | Payload Too Large | Cuerpo JSON mayor a `64 KB`. |
| `429` | Too Many Requests | Límite de peticiones superado (incluye cabecera `Retry-After`). |
| `502` / `504` | Bad Gateway / Timeout | `json-server` no responde o excedió `5000 ms`. |
