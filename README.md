# Sistema de Gestión Académica

Aplicación web cliente-servidor desarrollada con **HTML5, CSS3 y JavaScript** en la capa cliente y una API REST / proxy HTTP en **Node.js** conectado a **json-server** sobre `servidor/message.json`, manteniendo separación de capas (vista, estilos, lógica de interfaz, autenticación JWT/RBAC y validación/persistencia).

---

## Características Principales

- **Gestión de 7 colecciones:** Programas, Aprendices, Instructores, Cursos, Matrículas, Calificaciones y Usuarios con integridad referencial entre entidades.
- **Autenticación JWT (HS256) y Autorización por Roles (RBAC):** Contraseñas cifradas con `scrypt` (sal aleatoria por usuario), revocación de tokens al cerrar sesión (`/api/auth/logout`) y control de acceso diferenciado para `admin`, `instructor` y `aprendiz` en `frontend/auth-api.js`.
- **Reportes académicos en backend:** Endpoint `GET /api/reportes/academico` con promedio general, tasa de aprobación, resumen por curso y detección de aprendices en riesgo (`nota < 3.0`).
- **Validación en doble capa (cliente y servidor):** Bloqueo de caracteres no numéricos en tiempo real, verificación de formatos, rangos, unicidad y reglas de negocio tanto en el navegador como en `seguridad-api.js`.
- **Eliminado suave (Soft Delete):** Al eliminar en `programas`, `aprendices`, `instructores`, `cursos`, `matriculas` o `usuarios`, el registro no se destruye de `message.json`; se marca con `"eliminado": true`, `"eliminadoEn"` y `"eliminadoPor"` mediante `PATCH` interno, ocultándose de las vistas activas (salvo consulta administrativa con `?incluirEliminados=1`) y bloqueando el borrado si tiene dependencias activas (`409 Conflict`).
- **Historial académico protegido:** Las **calificaciones** no se pueden eliminar (`405`) para conservar la trazabilidad oficial; las correcciones se realizan mediante **Editar**, resaltando visualmente notas `< 3.0`.
- **Interfaz responsiva y accesible:** Pantalla de inicio de sesión y registro, sidebar deslizable en móviles pequeños, control visual acorde al rol y apartado **Ajustes visuales** (tema Claro/Oscuro/Automático, tamaño de botones, claridad de texto y escala tipográfica global).

---

## Tecnologías Utilizadas

- **Frontend:** HTML5, CSS3 y JavaScript puro (`frontend/frontend/`)
- **Backend / API REST, Autenticación y Seguridad:** Node.js HTTP & Crypto nativo (`frontend/proxy.js`, `frontend/auth-api.js`, `frontend/seguridad-api.js`)
- **Persistencia:** `json-server` (`^1.0.0-beta.15`) sobre `servidor/message.json`
- **Pruebas automatizadas:** Suite de integración HTTP en `frontend/pruebas-backend.js` (`cd servidor && npm test`)
- **Control de Versiones:** Git & GitHub (`develop` → `QA` → `main`)

---

## Estructura del Proyecto

```text
proyecto/
├── frontend/
│   ├── frontend/
│   │   ├── index.html        # Estructura semántica, modales y login/registro
│   │   ├── styles.css        # Estilos responsivos, temas, auth y accesibilidad
│   │   └── app.js            # Consumo de API con Bearer JWT, RBAC y validaciones
│   ├── proxy.js              # Servidor estático y API REST /api/* con Auth + RBAC
│   ├── auth-api.js           # Hashing scrypt, JWT HS256, revocación y matriz RBAC
│   ├── seguridad-api.js      # Esquemas, reglas cruzadas, integridad referencial y rate limiter
│   └── pruebas-backend.js    # Suite automatizada de 26 pruebas de integración (Sprint 2)
├── servidor/
│   ├── message.json          # Base de datos JSON (7 colecciones)
│   └── package.json          # Dependencia json-server y scripts start/test
├── capturas/                 # Evidencias de funcionamiento
├── API_ENDPOINTS.md          # Documentación formal de endpoints REST y matriz RBAC
├── AUDITORIA_SEGURIDAD.md    # Documentación de pruebas de estrés y hardening
└── README.md
```

---

## Requisitos Previos

- [Git](https://git-scm.com/)
- [Node.js](https://nodejs.org/) (v18 o superior; incluye `npm` y `npx`)

---

## Instalación y Ejecución Local

1. **Clona el repositorio:**
   ```bash
   git clone https://github.com/karoll-wq/gestion-academica.git
   cd gestion-academica
   ```

2. **Instala las dependencias del servidor (solo la primera vez):**
   ```bash
   cd servidor
   npm install
   cd ..
   ```

3. **Terminal 1 — Inicia `json-server` en primer plano (puerto `3000`):**
   ```bash
   cd servidor
   npx json-server --watch message.json --port 3000
   ```

4. **Terminal 2 — Inicia el proxy y cliente web (puerto `8080`):**
   ```bash
   cd frontend
   node proxy.js
   ```

5. **Abre la aplicación en el navegador:**
   ```text
   http://127.0.0.1:8080
   ```

6. **Cuentas de prueba iniciales (JWT / RBAC):**
   - **Administrador:** `admin@sena.edu.co` / `Admin123!`
   - **Instructor:** `carlos.ramirez@example.com` / `Instructor123!`
   - **Aprendiz:** `juan.perez@example.com` / `Aprendiz123!`

7. **Ejecuta la suite de pruebas automatizadas del backend (Sprint 2):**
   ```bash
   cd servidor
   npm test
   ```
   Consulta el detalle completo de todos los endpoints REST y permisos RBAC en [API_ENDPOINTS.md](API_ENDPOINTS.md).

---

## Límites de Campos y Explicación de Validaciones

Todas las restricciones se aplican en el cliente (`app.js`) y se vuelven a verificar en el servidor (`seguridad-api.js`) antes de escribir en `servidor/message.json`.

### 1. Programas (`programas`)

| Campo | Límite / Formato | Explicación |
| :--- | :--- | :--- |
| `nombre` | `3` a `100` caracteres, mín. 2 letras | Evita nombres vacíos, siglas sueltas o cadenas compuestas solo por números/símbolos, y previene desbordamientos visuales en tabla. |
| `codigo` | `3` a `20` caracteres (`A-Za-z0-9` y `-`), único | Estandariza claves cortas en mayúsculas (ej. `ADSO-2024`) sin códigos duplicados entre programas activos. |
| `nivel` | `Tecnólogo` o `Técnico` | Determina el nivel formativo y ajusta automáticamente el tope máximo permitido en `duracion`. |
| `duracion` | Entero `1` a `27` meses (`Técnico`) o `1` a `30` (`Tecnólogo`) | Bloquea en tiempo real letras, decimales y signos; ajusta el máximo según la duración normativa de cada nivel. |
| `estado` | Booleano (`Activo` / `Inactivo`) | Impide vincular nuevos aprendices o cursos a un programa inactivo. |

### 2. Aprendices (`aprendices`)

| Campo | Límite / Formato | Explicación |
| :--- | :--- | :--- |
| `tipoDocumento` | `CC`, `TI`, `CE`, `PPT`, `Pasaporte` | Define las reglas de formato y longitud del campo `documento`. |
| `documento` | `5` a `12` dígitos (`CC`/`TI`/`CE`/`PPT`) o `5` a `15` alfanuméricos (`Pasaporte`), único | Evita suplantaciones o registros duplicados activos; bloquea letras en documentos numéricos y normaliza pasaportes a mayúsculas. |
| `nombres` | `2` a `50` caracteres (solo letras, espacios, `'` y `-`) | Garantiza nombres reales legibles sin números ni caracteres especiales inválidos. |
| `apellidos` | `2` a `50` caracteres (solo letras, espacios, `'` y `-`) | Mantiene la misma consistencia tipográfica y de longitud que `nombres`. |
| `correo` | `6` a `100` caracteres, formato email válido, único | El mínimo de `6` coincide con la estructura válida más corta (`a@b.co`); se normaliza a minúsculas y no permite duplicados activos. |
| `telefono` | Exactamente `10` dígitos numéricos (sin dígitos todos iguales) | Corresponde al formato telefónico nacional (fijo o móvil) y rechaza valores ficticios como `0000000000`; solo permite escribir dígitos. |
| `fechaNacimiento` | Fecha real entre `14` y `100` años de edad | Asegura la edad mínima de ingreso (`14` años, acorde a formación SENA) y descarta fechas futuras o irreales. |
| `ciudad` | `2` a `60` caracteres (letras, espacios, `.`, `'` y `-`) | Permite municipios simples o compuestos sin aceptar cifras numéricas ni texto excesivo. |
| `programaId` | ID existente (`1` a `64` car.) de un programa `Activo` | Garantiza integridad referencial y evita inscribir en programas inactivos. |
| `estado` | `Activo` o `Inactivo` | Controla si el aprendiz puede ser matriculado en nuevos cursos. |

### 3. Instructores (`instructores`)

| Campo | Límite / Formato | Explicación |
| :--- | :--- | :--- |
| `tipoDocumento`, `documento`, `nombres`, `apellidos`, `correo` | Mismos límites y formatos que en **Aprendices** | Mantiene criterios uniformes de identificación y unicidad dentro de la colección `instructores`. |
| `especialidad` | `3` a `100` caracteres, mín. 2 letras | Exige una especialidad legible (evita códigos o números sueltos) con longitud acotada para tabla y tarjetas. |
| `estado` | Booleano (`Activo` / `Inactivo`) | Impide asignar nuevos cursos a instructores inactivos. |

### 4. Cursos (`cursos`)

| Campo | Límite / Formato | Explicación |
| :--- | :--- | :--- |
| `nombre` | `3` a `100` caracteres, mín. 2 letras, único por programa | Evita títulos solo numéricos y previene crear dos cursos con el mismo nombre dentro del mismo `programaId` (`409 Conflict`). |
| `descripcion` | `5` a `255` caracteres, mín. 2 letras | Obliga a detallar brevemente el contenido del curso respetando el tope máximo del bloque de descripción. |
| `horas` | Entero `20` a `400` (mostrado como `Xh`) | Solo permite ingresar dígitos; acota la intensidad horaria a un rango realista para cursos académicos. |
| `programaId` | ID existente (`1` a `64` car.) de un programa `Activo` | Vincula el curso a un programa válido y vigente. |
| `instructorId` | ID existente (`1` a `64` car.) de un instructor `Activo` | Asegura que el curso tenga un docente habilitado asignado. |
| `estado` | `Disponible` o `No disponible` | Permite habilitar o pausar la oferta de matrícula del curso. |

### 5. Matrículas (`matriculas`)

| Campo | Límite / Formato | Explicación |
| :--- | :--- | :--- |
| `aprendizId` | ID existente (`1` a `64` car.) | Debe existir y encontrarse `Activo` cuando el estado es `Matriculado`. |
| `cursoId` | ID existente (`1` a `64` car.), único junto a `aprendizId` | Impide matricular dos veces al mismo aprendiz en un mismo curso (`409 Conflict`) y exige curso `Disponible`. |
| `fechaMatricula` | Fecha real desde `2000-01-01` hasta hoy | Evita matrículas anacrónicas o con fechas futuras. |
| `estado` | `Matriculado` o `Retirado` | Controla si la matrícula puede recibir nuevas calificaciones. |

### 6. Calificaciones (`calificaciones`)

| Campo | Límite / Formato | Explicación |
| :--- | :--- | :--- |
| `matriculaId` | ID existente (`1` a `64` car.) | Al registrar o cambiar matrícula, exige que esté en estado `Matriculado` (rechaza matrículas `Retirado`). |
| `nota` | Número entre `0` y `5`, máximo `1` decimal | Solo admite dígitos y un separador decimal; sigue la escala de evaluación `0.0` a `5.0` y marca `< 3.0` como *En riesgo*. |
| `fecha` | Fecha real entre `fechaMatricula` y hoy | Garantiza coherencia cronológica: no se califica antes de matricularse ni en el futuro. |
| `observacion` | `3` a `200` caracteres, mín. 2 letras | Exige comentarios pedagógicos legibles y acotados. |
| *Eliminación* | **Bloqueada** (`405`/`403`) | El historial académico oficial no se elimina; ante errores debe corregirse con **Editar**. |

### 7. Controles Generales de Interfaz y Proxy

- **Buscador de tablas (`#busqueda`):** Límite de `100` caracteres en `index.html`.
- **Tamaño de payload JSON (`proxy.js`):** Máximo `64 KB` por petición (`413 Payload Too Large`) para mitigar envíos abusivos.
- **Control de tasa (`seguridad-api.js` / `proxy.js`):** Máximo `150` peticiones cada `10` segundos por IP (`429 Too Many Requests`).
- **Cola serializada y anti-Mass Assignment:** Las escrituras se ejecutan en orden secuencial (evitando condiciones de carrera TOCTOU) y solo persisten los campos definidos en cada esquema.

---

## Evidencias de Funcionamiento

### 1. Resumen general conectado al servidor (`Servidor conectado`)
![Resumen general](capturas/01-resumen.png)

### 2. Gestión de Aprendices
![Gestión de aprendices](capturas/02-aprendices.png)

### 3. Oferta de Cursos
![Oferta de cursos](capturas/03-cursos.png)

### 4. Módulo de Matrículas
![Módulo de matrículas](capturas/04-matriculas.png)

### 5. Historial de Calificaciones (resaltado de notas menores a 3.0)
![Historial de calificaciones](capturas/05-calificaciones.png)
