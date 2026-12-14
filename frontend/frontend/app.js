// Los datos se piden a /api, que proxy.js reenvía al json-server (puerto 3000).
const API = "/api";

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const etiqueta = (texto, tipo) => `<span class="etiqueta ${tipo}">${esc(texto)}</span>`;

function estado(v) {
  if (v === true) return etiqueta("Activo", "ok");
  if (v === false) return etiqueta("Inactivo", "off");
  const ok = ["Activo", "Disponible", "Matriculado"];
  const off = ["Inactivo", "Retirado", "No disponible"];
  return etiqueta(v, ok.includes(v) ? "ok" : off.includes(v) ? "off" : "alerta");
}

const nombreCompleto = (p) => (p ? `${p.nombres} ${p.apellidos}` : "—");
const hoy = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const haceAnios = (n) => {
  const d = new Date();
  d.setFullYear(d.getFullYear() - n);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const FECHA_MIN = "2000-01-01";
const resolver = (x) => (typeof x === "function" ? x() : x);

/* ---------- Reglas de validación compartidas ---------- */
const LETRAS = "A-Za-zÁÉÍÓÚÜÑáéíóúüñ";
const PATRONES = {
  nombre: { src: `[${LETRAS}]+(?:[ '’\\-][${LETRAS}]+)*`, msg: "solo letras, espacios, guion y apóstrofe" },
  lugar: { src: `[${LETRAS}]+(?:[ '’.\\-]+[${LETRAS}]+)*\\.?`, msg: "solo letras, espacios, punto, guion y apóstrofe" },
  codigo: { src: "[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*", msg: "solo letras, números y guiones (ej. ADSO-2024)" },
  texto: { src: `.*[${LETRAS}]{2,}.*`, msg: "debe incluir texto legible (al menos 2 letras)" },
};
for (const p of Object.values(PATRONES)) p.re = new RegExp(`^(?:${p.src})$`, "u");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TEL_REPETIDO_RE = /^(\d)\1{9}$/;

function fechaReal(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

let datos = {};
let vistaActual = "resumen";
let editandoId = null; // null = se está creando
let porEliminar = null;
let sesion = { token: null, usuario: null, permisos: {} };

const STORAGE_TOKEN = "ga_token";

function guardarToken(token) {
  sesion.token = token || null;
  try {
    if (token) sessionStorage.setItem(STORAGE_TOKEN, token);
    else sessionStorage.removeItem(STORAGE_TOKEN);
  } catch {}
}

function leerTokenGuardado() {
  try {
    return sessionStorage.getItem(STORAGE_TOKEN);
  } catch {
    return null;
  }
}

function puede(recurso, metodo) {
  const metodos = sesion.permisos?.[recurso];
  return Array.isArray(metodos) && metodos.includes(metodo);
}

async function apiFetch(ruta, opciones = {}) {
  const headers = new Headers(opciones.headers || {});
  if (sesion.token) headers.set("Authorization", `Bearer ${sesion.token}`);
  const r = await fetch(`${API}${ruta}`, { ...opciones, headers });
  if (r.status === 401 && !ruta.startsWith("/auth/login") && !ruta.startsWith("/auth/register")) {
    limpiarSesion("Tu sesión expiró o no es válida. Inicia sesión nuevamente.");
  }
  return r;
}

function buscar(recurso, id) {
  return (datos[recurso] || []).find((x) => String(x.id) === String(id));
}

function chipNota(n) {
  return n >= 4 ? etiqueta("Alto", "ok") : n >= 3 ? etiqueta("Aceptable", "alerta") : etiqueta("En riesgo", "off");
}

/* ---------- Opciones para los selectores ---------- */
const ESTADO_BOOL = [[true, "Activo"], [false, "Inactivo"]];
const ESTADO_TEXTO = [["Activo", "Activo"], ["Inactivo", "Inactivo"]];
const opProgramas = () => datos.programas.map((p) => [p.id, `${p.nombre} (${p.codigo})`]);
const opAprendices = () => datos.aprendices.map((a) => [a.id, `${nombreCompleto(a)} (${a.documento})`]);
const opInstructores = () => datos.instructores.map((i) => [i.id, nombreCompleto(i)]);
const opCursos = () => datos.cursos.map((c) => [c.id, c.nombre]);
const opMatriculas = () =>
  datos.matriculas.map((m) => [
    m.id,
    `${nombreCompleto(buscar("aprendices", m.aprendizId))} en ${buscar("cursos", m.cursoId)?.nombre ?? "curso eliminado"}`,
  ]);

/* ---------- Tipo de documento (retrocompatible con registros sin tipoDocumento en BD) ---------- */
const TIPOS_DOCUMENTO = [
  ["CC", "CC · Cédula de ciudadanía"],
  ["TI", "TI · Tarjeta de identidad"],
  ["CE", "CE · Cédula de extranjería"],
  ["PPT", "PPT · Permiso por Protección Temporal"],
  ["Pasaporte", "Pasaporte"],
];

function edadEnAnios(fechaNac) {
  if (!fechaReal(fechaNac)) return null;
  const hoyD = new Date();
  const [y, m, d] = fechaNac.split("-").map(Number);
  let edad = hoyD.getFullYear() - y;
  if (hoyD.getMonth() + 1 < m || (hoyD.getMonth() + 1 === m && hoyD.getDate() < d)) edad -= 1;
  return edad;
}

function tipoDocumentoDe(r, porDefecto = "CC") {
  if (r?.tipoDocumento) return r.tipoDocumento;
  const edad = edadEnAnios(r?.fechaNacimiento);
  if (edad !== null && edad < 18) return "TI";
  return porDefecto;
}

/* ---------- Campos compartidos (mismos límites en todos los recursos) ---------- */
const F_TIPO_DOCUMENTO = { n: "tipoDocumento", t: "Tipo de documento", tipo: "select", opciones: TIPOS_DOCUMENTO, defecto: () => "CC" };
const F_DOCUMENTO = { n: "documento", t: "Número de documento", tipo: "text", inputmode: "numeric", pattern: "[0-9]{5,12}", title: "solo números, entre 5 y 12 dígitos", largo: [5, 12], unico: true };
const F_NOMBRES = { n: "nombres", t: "Nombres", tipo: "text", patron: "nombre", largo: [2, 50] };
const F_APELLIDOS = { n: "apellidos", t: "Apellidos", tipo: "text", patron: "nombre", largo: [2, 50] };
const F_CORREO = { n: "correo", t: "Correo", tipo: "email", largo: [6, 100], unico: true };

/* ---------- Configuración de cada recurso ---------- */
const RECURSOS = {
  programas: {
    titulo: "Programas",
    singular: "programa",
    subtitulo: "Programas de formación disponibles y sus relaciones.",
    etiqueta: (r) => `el programa ${r.nombre}`,
    columnas: [
      ["Programa", (r) => `${esc(r.nombre)}<small>${esc(r.codigo)}</small>`],
      ["Nivel", (r) => esc(r.nivel)],
      ["Duración", (r) => `${esc(r.duracion)} meses`],
      ["Relacionados", (r) => {
        const c = datos.cursos.filter((x) => String(x.programaId) === String(r.id)).length;
        const a = datos.aprendices.filter((x) => String(x.programaId) === String(r.id)).length;
        return `${c} curso${c === 1 ? "" : "s"}<small>${a} ${a === 1 ? "aprendiz" : "aprendices"}</small>`;
      }],
      ["Estado", (r) => estado(r.estado)],
    ],
    campos: [
      { n: "nombre", t: "Nombre", tipo: "text", ancho: true, patron: "texto", largo: [3, 100] },
      { n: "codigo", t: "Código", tipo: "text", patron: "codigo", largo: [3, 20], mayus: true, unico: true },
      { n: "nivel", t: "Nivel", tipo: "select", opciones: [["Tecnólogo", "Tecnólogo"], ["Técnico", "Técnico"]] },
      { n: "duracion", t: "Duración (meses)", tipo: "number", inputmode: "numeric", min: 1, max: 30, entero: true, num: true },
      { n: "estado", t: "Estado", tipo: "select", opciones: ESTADO_BOOL, bool: true },
    ],
    dependencias: [
      ["cursos", "programaId", "curso", "cursos"],
      ["aprendices", "programaId", "aprendiz", "aprendices"],
    ],
    reglas: (d) => {
      const maxMeses = d.nivel === "Técnico" ? 27 : 30;
      return Number.isFinite(d.duracion) && d.duracion > maxMeses
        ? [`Duración (meses): para nivel ${d.nivel} el máximo permitido es ${maxMeses} meses.`]
        : [];
    },
  },
  aprendices: {
    titulo: "Aprendices",
    singular: "aprendiz",
    subtitulo: "Personas inscritas en formación.",
    etiqueta: (r) => `a ${nombreCompleto(r)}`,
    columnas: [
      ["Aprendiz", (r) => `${esc(nombreCompleto(r))}<small>${esc(tipoDocumentoDe(r))} ${esc(r.documento)} · ${esc(buscar("programas", r.programaId)?.codigo ?? "Sin programa")}</small>`],
      ["Contacto", (r) => `${esc(r.correo)}<small>${esc(r.telefono)}</small>`],
      ["Nacimiento", (r) => esc(r.fechaNacimiento)],
      ["Ciudad", (r) => esc(r.ciudad)],
      ["Estado", (r) => estado(r.estado)],
    ],
    campos: [
      F_TIPO_DOCUMENTO,
      F_DOCUMENTO,
      F_NOMBRES,
      F_APELLIDOS,
      F_CORREO,
      { n: "telefono", t: "Teléfono", tipo: "tel", inputmode: "numeric", pattern: "[0-9]{10}", title: "solo números, 10 dígitos sin espacios", largo: [10, 10] },
      { n: "fechaNacimiento", t: "Fecha de nacimiento", tipo: "date", min: () => haceAnios(100), max: () => haceAnios(14), ayuda: "el aprendiz debe tener entre 14 y 100 años" },
      { n: "ciudad", t: "Ciudad", tipo: "text", patron: "lugar", largo: [2, 60] },
      { n: "programaId", t: "Programa", tipo: "select", opciones: opProgramas, fk: true, ref: "programas", ancho: true },
      { n: "estado", t: "Estado", tipo: "select", opciones: ESTADO_TEXTO },
    ],
    dependencias: [["matriculas", "aprendizId", "matrícula", "matrículas"]],
    reglas: (d, { cambio }) => {
      const p = buscar("programas", d.programaId);
      return p && cambio("programaId") && p.estado !== true ? ["Programa: el programa seleccionado está inactivo."] : [];
    },
  },
  instructores: {
    titulo: "Instructores",
    singular: "instructor",
    subtitulo: "Equipo docente y su especialidad.",
    etiqueta: (r) => `a ${nombreCompleto(r)}`,
    columnas: [
      ["Instructor", (r) => `${esc(nombreCompleto(r))}<small>${esc(tipoDocumentoDe(r))} ${esc(r.documento)}</small>`],
      ["Correo", (r) => esc(r.correo)],
      ["Especialidad", (r) => esc(r.especialidad)],
      ["Estado", (r) => estado(r.estado)],
    ],
    campos: [
      F_TIPO_DOCUMENTO,
      F_DOCUMENTO,
      F_NOMBRES,
      F_APELLIDOS,
      F_CORREO,
      { n: "especialidad", t: "Especialidad", tipo: "text", patron: "texto", largo: [3, 100] },
      { n: "estado", t: "Estado", tipo: "select", opciones: ESTADO_BOOL, bool: true },
    ],
    dependencias: [["cursos", "instructorId", "curso", "cursos"]],
  },
  cursos: {
    titulo: "Cursos",
    singular: "curso",
    subtitulo: "Oferta de cursos con su programa e instructor.",
    etiqueta: (r) => `el curso ${r.nombre}`,
    columnas: [
      ["Curso", (r) => `${esc(r.nombre)}<small>${esc(r.descripcion)}</small>`],
      ["Programa", (r) => esc(buscar("programas", r.programaId)?.codigo ?? buscar("programas", r.programaId)?.nombre ?? "—")],
      ["Horas", (r) => `${esc(r.horas)} h`],
      ["Instructor", (r) => esc(nombreCompleto(buscar("instructores", r.instructorId)))],
      ["Estado", (r) => estado(r.estado)],
    ],
    campos: [
      { n: "nombre", t: "Nombre", tipo: "text", ancho: true, patron: "texto", largo: [3, 100] },
      { n: "descripcion", t: "Descripción", tipo: "textarea", ancho: true, patron: "texto", largo: [5, 255] },
      { n: "horas", t: "Horas (20 a 400)", tipo: "number", inputmode: "numeric", min: 20, max: 400, entero: true, num: true },
      { n: "programaId", t: "Programa", tipo: "select", opciones: opProgramas, fk: true, ref: "programas" },
      { n: "instructorId", t: "Instructor", tipo: "select", opciones: opInstructores, fk: true, ref: "instructores" },
      { n: "estado", t: "Estado", tipo: "select", opciones: [["Disponible", "Disponible"], ["No disponible", "No disponible"]] },
    ],
    dependencias: [["matriculas", "cursoId", "matrícula", "matrículas"]],
    reglas: (d, { idActual, cambio }) => {
      const er = [];
      const repetido = datos.cursos.some(
        (c) =>
          String(c.id) !== String(idActual) &&
          String(c.programaId) === String(d.programaId) &&
          String(c.nombre ?? "").trim().toLowerCase() === String(d.nombre ?? "").trim().toLowerCase()
      );
      if (repetido) er.push("Nombre: ya existe un curso con ese nombre en el programa seleccionado.");
      const p = buscar("programas", d.programaId);
      if (p && cambio("programaId") && p.estado !== true) er.push("Programa: el programa seleccionado está inactivo.");
      const i = buscar("instructores", d.instructorId);
      if (i && cambio("instructorId") && i.estado !== true) er.push("Instructor: el instructor seleccionado está inactivo.");
      return er;
    },
  },
  matriculas: {
    titulo: "Matrículas",
    singular: "matrícula",
    subtitulo: "Relación entre aprendices y cursos.",
    etiqueta: (r) => `la matrícula de ${nombreCompleto(buscar("aprendices", r.aprendizId))}`,
    columnas: [
      ["Aprendiz", (r) => esc(nombreCompleto(buscar("aprendices", r.aprendizId)))],
      ["Curso", (r) => esc(buscar("cursos", r.cursoId)?.nombre ?? "—")],
      ["Fecha", (r) => esc(r.fechaMatricula)],
      ["Estado", (r) => estado(r.estado)],
    ],
    campos: [
      { n: "aprendizId", t: "Aprendiz", tipo: "select", opciones: opAprendices, fk: true, ref: "aprendices", ancho: true },
      { n: "cursoId", t: "Curso", tipo: "select", opciones: opCursos, fk: true, ref: "cursos", ancho: true },
      { n: "fechaMatricula", t: "Fecha de matrícula", tipo: "date", defecto: hoy, min: FECHA_MIN, max: hoy },
      { n: "estado", t: "Estado", tipo: "select", opciones: [["Matriculado", "Matriculado"], ["Retirado", "Retirado"]] },
    ],
    dependencias: [["calificaciones", "matriculaId", "calificación", "calificaciones"]],
    reglas: (d, { idActual, cambio }) => {
      const er = [];
      const repetida = datos.matriculas.some(
        (m) => String(m.id) !== String(idActual) && String(m.aprendizId) === String(d.aprendizId) && String(m.cursoId) === String(d.cursoId)
      );
      if (repetida) er.push("Este aprendiz ya tiene una matrícula en este curso. Edita esa en lugar de crear otra.");
      if (d.estado === "Matriculado") {
        const a = buscar("aprendices", d.aprendizId);
        const c = buscar("cursos", d.cursoId);
        if (a && (cambio("aprendizId") || cambio("estado")) && a.estado !== "Activo") er.push("Aprendiz: no se puede matricular a un aprendiz inactivo.");
        if (c && (cambio("cursoId") || cambio("estado")) && c.estado !== "Disponible") er.push("Curso: el curso no está disponible.");
      }
      return er;
    },
  },
  calificaciones: {
    titulo: "Calificaciones",
    singular: "calificación",
    subtitulo: "Notas registradas por matrícula (escala de 0 a 5). El historial académico no se elimina; usa Editar si requieres corregir una nota.",
    // Las calificaciones no se pueden eliminar porque forman parte del historial académico oficial
    // y garantizan la trazabilidad e integridad de las evaluaciones; ante un error se deben editar.
    noEliminable: true,
    etiqueta: (r) => `la nota ${Number(r.nota).toFixed(1)} de ${nombreCompleto(buscar("aprendices", buscar("matriculas", r.matriculaId)?.aprendizId))}`,
    columnas: [
      ["Aprendiz", (r) => esc(nombreCompleto(buscar("aprendices", buscar("matriculas", r.matriculaId)?.aprendizId)))],
      ["Curso", (r) => esc(buscar("cursos", buscar("matriculas", r.matriculaId)?.cursoId)?.nombre ?? "—")],
      ["Nota", (r) => `<span class="nota">${Number(r.nota).toFixed(1)}</span> ${chipNota(r.nota)}`],
      ["Observación", (r) => esc(r.observacion)],
      ["Fecha", (r) => esc(r.fecha)],
    ],
    campos: [
      { n: "matriculaId", t: "Matrícula", tipo: "select", opciones: opMatriculas, fk: true, ref: "matriculas", ancho: true },
      { n: "nota", t: "Nota (0 a 5)", tipo: "number", inputmode: "decimal", min: 0, max: 5, step: 0.1, decimales: 1, num: true },
      { n: "fecha", t: "Fecha", tipo: "date", defecto: hoy, min: FECHA_MIN, max: hoy },
      { n: "observacion", t: "Observación", tipo: "text", ancho: true, patron: "texto", largo: [3, 200] },
    ],
    dependencias: [],
    reglas: (d, { cambio }) => {
      const er = [];
      const m = buscar("matriculas", d.matriculaId);
      if (m && cambio("matriculaId") && m.estado !== "Matriculado") {
        er.push("Matrícula: no se pueden registrar calificaciones en una matrícula retirada.");
      }
      if (m && m.fechaMatricula && d.fecha < m.fechaMatricula) {
        er.push(`Fecha: no puede ser anterior a la fecha de matrícula (${m.fechaMatricula}).`);
      }
      return er;
    },
  },
};

/* ---------- Carga de datos ---------- */
async function cargarDatos() {
  const nombres = Object.keys(RECURSOS);
  const respuestas = await Promise.all(
    nombres.map(async (n) => {
      const r = await apiFetch(`/${n}`);
      if (!r.ok) {
        const err = new Error(n);
        err.status = r.status;
        throw err;
      }
      return r.json();
    })
  );
  nombres.forEach((n, i) => {
    const lista = Array.isArray(respuestas[i]) ? respuestas[i] : [];
    datos[n] = lista.filter((x) => !x?.eliminado);
  });
}

async function cargar() {
  const api = document.getElementById("estadoApi");
  try {
    await cargarDatos();
    api.textContent = "Servidor conectado";
    api.className = "estado-api ok";
    return true;
  } catch (e) {
    if (e?.status === 401) return false;
    api.textContent = "Sin conexión con el servidor";
    api.className = "estado-api error";
    document.getElementById("vista").innerHTML =
      `<div class="panel vacio">No se pudieron cargar los datos. Verifica que json-server y proxy.js estén corriendo y recarga la página.</div>`;
    return false;
  }
}

async function recargar() {
  await cargarDatos();
  pintarMenu();
  if (vistaActual === "resumen") pintarResumen();
  else if (vistaActual === "apariencia") pintarApariencia();
  else pintarTabla(document.getElementById("busqueda").value);
}

/* ---------- Ajustes visuales (tema, botones, claridad y tamaño de letra) ---------- */
const AJUSTES_DEFECTO = { tema: "auto", botones: "grande", claridad: "clara", letra: "normal" };
const mediaOscuro = window.matchMedia("(prefers-color-scheme: dark)");
let ajustes = cargarAjustes();

function cargarAjustes() {
  try {
    const guardado = JSON.parse(localStorage.getItem("ga_apariencia") || "{}");
    return {
      tema: ["claro", "oscuro", "auto"].includes(guardado.tema) ? guardado.tema : AJUSTES_DEFECTO.tema,
      botones: ["normal", "grande", "extragrande"].includes(guardado.botones) ? guardado.botones : AJUSTES_DEFECTO.botones,
      claridad: ["estandar", "clara", "maxima"].includes(guardado.claridad) ? guardado.claridad : AJUSTES_DEFECTO.claridad,
      letra: ["normal", "grande", "muygrande"].includes(guardado.letra) ? guardado.letra : AJUSTES_DEFECTO.letra,
    };
  } catch {
    return { ...AJUSTES_DEFECTO };
  }
}

function aplicarAjustes() {
  const root = document.documentElement;
  const temaActivo = ajustes.tema === "auto" ? (mediaOscuro.matches ? "oscuro" : "claro") : ajustes.tema;
  root.dataset.temaActivo = temaActivo;
  root.dataset.botones = ajustes.botones;
  root.dataset.claridad = ajustes.claridad;
  root.dataset.letra = ajustes.letra;
  try {
    localStorage.setItem("ga_apariencia", JSON.stringify(ajustes));
  } catch {}
}

mediaOscuro.addEventListener("change", () => {
  if (ajustes.tema === "auto") aplicarAjustes();
});

aplicarAjustes();

/* ---------- Sidebar móvil ---------- */
const sidebarEl = document.getElementById("sidebar");
const sidebarFondoEl = document.getElementById("sidebarFondo");
const btnMenuEl = document.getElementById("btnMenu");
const btnCerrarMenuEl = document.getElementById("btnCerrarMenu");

function abrirSidebar(abrir) {
  sidebarEl.classList.toggle("abierto", abrir);
  sidebarFondoEl.hidden = !abrir;
  btnMenuEl?.setAttribute("aria-expanded", String(abrir));
}

btnMenuEl?.addEventListener("click", () => abrirSidebar(true));
btnCerrarMenuEl?.addEventListener("click", () => abrirSidebar(false));
sidebarFondoEl?.addEventListener("click", () => abrirSidebar(false));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && sidebarEl.classList.contains("abierto")) abrirSidebar(false);
});

/* ---------- Menú ---------- */
function pintarMenu() {
  const items = [
    ["resumen", "Resumen", null],
    ...Object.entries(RECURSOS).map(([k, v]) => [k, v.titulo, datos[k]?.length]),
    ["apariencia", "Ajustes visuales", null, true],
  ];
  document.getElementById("menu").innerHTML = items
    .map(([k, t, n, sep]) => `<li${sep ? ' class="menu-separador"' : ""}><button data-vista="${k}" ${k === vistaActual ? 'aria-current="page"' : ""}>
        <span>${t}</span>${n != null ? `<span class="cuenta">${n}</span>` : ""}</button></li>`)
    .join("");
}

document.getElementById("menu").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-vista]");
  if (b) {
    abrirSidebar(false);
    ir(b.dataset.vista);
  }
});

/* ---------- Vistas ---------- */
function ir(vista) {
  vistaActual = RECURSOS[vista] || vista === "resumen" || vista === "apariencia" ? vista : "resumen";
  history.replaceState(null, "", `#${vistaActual}`);
  document.getElementById("busqueda").value = "";
  pintarMenu();
  if (vistaActual === "resumen") pintarResumen();
  else if (vistaActual === "apariencia") pintarApariencia();
  else pintarTabla();
}

function pintarApariencia() {
  document.getElementById("titulo").textContent = "Ajustes visuales";
  document.getElementById("subtitulo").textContent = "Personaliza el tamaño de los botones, la claridad y el tamaño de la letra.";
  document.getElementById("buscador").hidden = true;
  document.getElementById("btnNuevo").hidden = true;

  const grupo = (clave, titulo, desc, opciones) => `
    <div class="panel ajuste-grupo">
      <div>
        <h2>${titulo}</h2>
        <p>${desc}</p>
      </div>
      <div class="ajuste-opciones">
        ${opciones
          .map(
            ([val, label]) =>
              `<button type="button" class="ajuste-btn" data-ajuste="${clave}" data-valor="${val}" aria-pressed="${ajustes[clave] === val}">${label}</button>`
          )
          .join("")}
      </div>
    </div>`;

  document.getElementById("vista").innerHTML = `
    <div class="ajustes-grid">
      ${grupo("tema", "Tema de color", "Elige entre modo claro, modo oscuro o seguir el tema del dispositivo.", [
        ["claro", "Claro"],
        ["oscuro", "Oscuro"],
        ["auto", "Automático"],
      ])}
      ${grupo("botones", "Tamaño de los botones", "Ajusta la altura y el área táctil de los botones CRUD y del menú.", [
        ["normal", "Normal"],
        ["grande", "Grande"],
        ["extragrande", "Extra grande"],
      ])}
      ${grupo("claridad", "Claridad de la letra", "Aumenta el contraste de textos, etiquetas y bordes.", [
        ["estandar", "Estándar"],
        ["clara", "Más clara"],
        ["maxima", "Máximo contraste"],
      ])}
      ${grupo("letra", "Tamaño de toda la letra", "Escala el tamaño de todos los textos de la página.", [
        ["normal", "Normal (100%)"],
        ["grande", "Grande (115%)"],
        ["muygrande", "Muy grande (130%)"],
      ])}
      <div class="panel ajuste-grupo">
        <h2>Vista previa</h2>
        <div class="vista-previa">
          <div>
            <strong>Ejemplo de texto principal</strong>
            <div style="color:var(--texto-suave)">Etiqueta secundaria con la claridad actual</div>
          </div>
          <div class="vista-previa-acciones">
            <button type="button" class="btn-fila">Editar</button>
            <button type="button" class="btn-fila peligro-texto">Eliminar</button>
            <button type="button" class="btn primario" id="guardarAjustes">Guardar</button>
          </div>
        </div>
        <div class="botones" style="justify-content:flex-start">
          <button type="button" class="btn" id="restablecerAjustes">Restablecer valores</button>
        </div>
      </div>
    </div>`;
}

function pintarResumen() {
  document.getElementById("titulo").textContent = "Resumen";
  document.getElementById("subtitulo").textContent = "Vista general de programas, aprendices y cursos.";
  document.getElementById("buscador").hidden = true;
  document.getElementById("btnNuevo").hidden = true;

  const stats = Object.entries(RECURSOS)
    .map(([k, v]) => `<button class="estadistica" data-vista="${k}"><strong>${datos[k].length}</strong><span>${v.titulo}</span></button>`)
    .join("");

  const ultimas = [...datos.matriculas].sort((a, b) => b.fechaMatricula.localeCompare(a.fechaMatricula)).slice(0, 4)
    .map((m) => `<li><div>${esc(nombreCompleto(buscar("aprendices", m.aprendizId)))}
        <small>${esc(buscar("cursos", m.cursoId)?.nombre)} · ${esc(m.fechaMatricula)}</small></div>${estado(m.estado)}</li>`)
    .join("");

  const prom = datos.calificaciones.reduce((s, c) => s + c.nota, 0) / (datos.calificaciones.length || 1);
  const porCurso = datos.cursos.map((c) => {
    const ids = datos.matriculas.filter((m) => String(m.cursoId) === String(c.id)).map((m) => String(m.id));
    const notas = datos.calificaciones.filter((n) => ids.includes(String(n.matriculaId))).map((n) => n.nota);
    const media = notas.length ? notas.reduce((a, b) => a + b, 0) / notas.length : null;
    const clase = media >= 4 ? "" : media >= 3 ? "media" : "baja";
    return `<li><div style="flex:1">${esc(c.nombre)}
      <div class="barra"><i class="${clase}" style="width:${media ? (media / 5) * 100 : 0}%"></i></div></div>
      <strong class="nota">${media ? media.toFixed(1) : "—"}</strong></li>`;
  }).join("");

  document.getElementById("vista").innerHTML = `
    <div class="estadisticas">${stats}</div>
    <div class="paneles">
      <div class="panel"><h2>Matrículas recientes</h2><ul class="lista">${ultimas}</ul></div>
      <div class="panel"><h2>Promedio por curso</h2><ul class="lista">${porCurso}</ul>
        <p style="margin:1rem 0 0;color:var(--texto-suave)">Promedio general: <strong class="nota">${prom.toFixed(1)}</strong></p></div>
    </div>`;
}

function pintarTabla(filtro = "") {
  const cfg = RECURSOS[vistaActual];
  const puedeCrear = puede(vistaActual, "POST");
  const puedeEditar = puede(vistaActual, "PUT");
  const puedeEliminar = !cfg.noEliminable && puede(vistaActual, "DELETE");
  const tieneAcciones = puedeEditar || puedeEliminar;

  document.getElementById("titulo").textContent = cfg.titulo;
  document.getElementById("subtitulo").textContent = cfg.subtitulo;
  document.getElementById("buscador").hidden = false;
  const nuevo = document.getElementById("btnNuevo");
  nuevo.hidden = !puedeCrear;
  nuevo.textContent = `Agregar ${cfg.singular}`;

  const q = filtro.trim().toLowerCase();
  const filas = datos[vistaActual].filter((r) => {
    if (!q) return true;
    const texto = cfg.columnas.map(([, f]) => f(r).replace(/<[^>]*>/g, " ")).join(" ").toLowerCase();
    return texto.includes(q);
  });

  const cuerpo = filas.length
    ? filas.map((r) => `<tr>${cfg.columnas.map(([t, f]) => `<td data-label="${esc(t)}"><div class="celda">${f(r)}</div></td>`).join("")}
        ${tieneAcciones ? `<td class="acciones" data-label="Acciones">
          <div class="acciones-grupo">
            ${puedeEditar ? `<button class="btn-fila" data-accion="editar" data-id="${esc(r.id)}" aria-label="Editar ${esc(cfg.singular)}">Editar</button>` : ""}
            ${puedeEliminar ? `<button class="btn-fila peligro-texto" data-accion="eliminar" data-id="${esc(r.id)}" aria-label="Eliminar ${esc(cfg.singular)}">Eliminar</button>` : ""}
          </div>
        </td>` : ""}</tr>`).join("")
    : `<tr><td colspan="${cfg.columnas.length + (tieneAcciones ? 1 : 0)}" class="vacio">${
        q ? `No hay resultados para “${esc(filtro)}”. Prueba con otra palabra.`
          : `Todavía no hay ${cfg.titulo.toLowerCase()}.${puedeCrear ? ` Usa “Agregar ${cfg.singular}” para crear el primero.` : ""}`}</td></tr>`;

  document.getElementById("vista").innerHTML = `
    <div class="tabla-caja"><table>
      <caption>${filas.length} de ${datos[vistaActual].length} registros${tieneAcciones ? "" : " · Modo solo lectura"}</caption>
      <thead><tr>${cfg.columnas.map(([t]) => `<th scope="col">${t}</th>`).join("")}${tieneAcciones ? '<th scope="col">Acciones</th>' : ""}</tr></thead>
      <tbody>${cuerpo}</tbody></table></div>`;
}

document.getElementById("busqueda").addEventListener("input", (e) => {
  if (RECURSOS[vistaActual]) pintarTabla(e.target.value);
});

document.getElementById("vista").addEventListener("click", (e) => {
  const aj = e.target.closest("button[data-ajuste]");
  if (aj) {
    ajustes[aj.dataset.ajuste] = aj.dataset.valor;
    aplicarAjustes();
    pintarApariencia();
    return;
  }
  if (e.target.closest("#guardarAjustes")) {
    aplicarAjustes();
    ir("resumen");
    window.scrollTo(0, 0);
    aviso("Ajustes guardados.");
    return;
  }
  if (e.target.closest("#restablecerAjustes")) {
    ajustes = { ...AJUSTES_DEFECTO };
    aplicarAjustes();
    pintarApariencia();
    aviso("Ajustes restablecidos.");
    return;
  }
  const b = e.target.closest("button[data-vista]");
  if (b) return ir(b.dataset.vista);
  const a = e.target.closest("button[data-accion]");
  if (!a) return;
  const registro = buscar(vistaActual, a.dataset.id);
  if (!registro) return;
  a.dataset.accion === "editar" ? abrirFormulario(registro) : pedirEliminar(registro);
});

/* ---------- Avisos ---------- */
let temporizadorAviso;
function aviso(texto, error = false) {
  const el = document.getElementById("aviso");
  el.textContent = texto;
  el.className = `aviso visible${error ? " error" : ""}`;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => el.classList.remove("visible"), error ? 6000 : 3500);
}

/* ---------- Crear y editar ---------- */
const dialogo = document.getElementById("dialogo");
const formulario = document.getElementById("formulario");
const errorForm = document.getElementById("errorForm");

function atributos(c, claves) {
  const rango = c.largo ? `${c.largo[0]} a ${c.largo[1]} caracteres` : "";
  const titleAuto = c.patron
    ? rango
      ? `${PATRONES[c.patron].msg} (${rango})`
      : PATRONES[c.patron].msg
    : rango || null;
  const a = {
    min: resolver(c.min),
    max: resolver(c.max),
    step: c.step,
    pattern: c.pattern ?? (c.patron ? PATRONES[c.patron].src : null),
    title: c.title ?? titleAuto,
    inputmode: c.inputmode,
  };
  if (c.largo) [a.minlength, a.maxlength] = c.largo;
  return Object.entries(a)
    .filter(([k, v]) => v != null && claves.includes(k))
    .map(([k, v]) => `${k}="${esc(v)}"`)
    .join(" ");
}

function campoHTML(c, valor) {
  const id = `campo_${c.n}`;
  const base = `id="${id}" name="${c.n}" required`;
  let control;
  if (c.tipo === "select") {
    const ops = resolver(c.opciones);
    const vacio = c.fk ? `<option value="">Selecciona una opción</option>` : "";
    control = `<select ${base}>${vacio}${ops
      .map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(valor) ? " selected" : ""}>${esc(l)}</option>`)
      .join("")}</select>`;
  } else if (c.tipo === "textarea") {
    control = `<textarea ${base} ${atributos(c, ["minlength", "maxlength", "title"])} rows="3">${esc(valor)}</textarea>`;
  } else {
    const extra = atributos(c, ["min", "max", "step", "pattern", "title", "inputmode", "minlength", "maxlength"]);
    control = `<input type="${c.tipo}" ${base} ${extra} value="${esc(valor)}">`;
  }
  return `<div class="campo${c.ancho ? " ancho" : ""}"><label for="${id}">${c.t}</label>${control}</div>`;
}

const TECLAS_NAVEGACION = new Set([
  "Backspace", "Delete", "Tab", "Escape", "Enter",
  "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End",
]);

function modoEntradaCampo(c) {
  if (c.n === "documento") {
    return () => (document.getElementById("campo_tipoDocumento")?.value === "Pasaporte" ? "alfanum" : "digitos");
  }
  if (c.n === "telefono") return () => "digitos";
  if (c.num) return () => (c.entero ? "entero" : "decimal");
  return null;
}

function restringirEntradaNumerica(el, obtenerModo) {
  const limpiarTexto = (s, modo) => {
    if (modo === "alfanum") return s.replace(/[^A-Za-z0-9]+/g, "");
    if (modo === "decimal") {
      const norm = s.replace(/,/g, ".").replace(/[^\d.]+/g, "");
      const partes = norm.split(".");
      return partes.length > 1 ? `${partes[0]}.${partes.slice(1).join("").slice(0, 1)}` : norm;
    }
    return s.replace(/\D+/g, "");
  };

  el.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || TECLAS_NAVEGACION.has(e.key) || e.key.length !== 1) return;
    const modo = obtenerModo();
    if (modo === "alfanum") {
      if (!/^[A-Za-z0-9]$/.test(e.key)) e.preventDefault();
      return;
    }
    if (modo === "decimal") {
      if (!/^[\d.,]$/.test(e.key) || ((e.key === "." || e.key === ",") && el.value.includes("."))) e.preventDefault();
      return;
    }
    if (!/^\d$/.test(e.key)) e.preventDefault();
  });

  el.addEventListener("beforeinput", (e) => {
    if (e.data == null) return;
    const modo = obtenerModo();
    const ok =
      modo === "alfanum"
        ? /^[A-Za-z0-9]+$/.test(e.data)
        : modo === "decimal"
          ? /^[\d.,]+$/.test(e.data)
          : /^\d+$/.test(e.data);
    if (!ok) e.preventDefault();
  });

  el.addEventListener("paste", (e) => {
    const texto = (e.clipboardData || window.clipboardData)?.getData("text") ?? "";
    const modo = obtenerModo();
    const limpio = limpiarTexto(texto, modo);
    if (limpio === texto) return;
    e.preventDefault();
    if (!limpio) return;
    if (el.type === "number") {
      el.value = limpio;
    } else {
      const max = el.maxLength > 0 ? el.maxLength : Infinity;
      const ini = el.selectionStart ?? el.value.length;
      const fin = el.selectionEnd ?? el.value.length;
      el.value = (el.value.slice(0, ini) + limpio + el.value.slice(fin)).slice(0, max);
    }
  });

  el.addEventListener("input", () => {
    const modo = obtenerModo();
    if (el.type === "number") {
      if (el.validity.badInput) return;
      if (modo === "decimal" && /\.\d{2,}$/.test(el.value)) {
        el.value = el.value.replace(/(\.\d)\d+/, "$1");
      } else if (modo === "entero") {
        const soloDig = el.value.replace(/\D+/g, "");
        if (el.value !== soloDig) el.value = soloDig;
      }
      return;
    }
    const max = el.maxLength > 0 ? el.maxLength : Infinity;
    const filtro = modo === "alfanum" ? /[^A-Za-z0-9]+/g : /\D+/g;
    const limpio = el.value.replace(filtro, "").slice(0, max);
    if (el.value !== limpio) el.value = limpio;
  });
}

function actualizarAtributosDocumento() {
  const selTipo = document.getElementById("campo_tipoDocumento");
  const inpDoc = document.getElementById("campo_documento");
  if (!selTipo || !inpDoc) return;
  if (selTipo.value === "Pasaporte") {
    inpDoc.inputMode = "text";
    inpDoc.pattern = "[A-Za-z0-9]{5,15}";
    inpDoc.minLength = 5;
    inpDoc.maxLength = 15;
    inpDoc.title = "letras y números, entre 5 y 15 caracteres";
    inpDoc.value = inpDoc.value.replace(/[^A-Za-z0-9]+/g, "").slice(0, 15);
  } else {
    inpDoc.inputMode = "numeric";
    inpDoc.pattern = "[0-9]{5,12}";
    inpDoc.minLength = 5;
    inpDoc.maxLength = 12;
    inpDoc.title = "solo números, entre 5 y 12 dígitos";
    inpDoc.value = inpDoc.value.replace(/\D+/g, "").slice(0, 12);
  }
}

function actualizarAtributosDuracion() {
  const selNivel = document.getElementById("campo_nivel");
  const inpDur = document.getElementById("campo_duracion");
  if (!selNivel || !inpDur) return;
  const maxMeses = selNivel.value === "Técnico" ? 27 : 30;
  inpDur.max = String(maxMeses);
  inpDur.placeholder = `1 a ${maxMeses} meses`;
  inpDur.title = `Entre 1 y ${maxMeses} meses para nivel ${selNivel.value}`;
}

function abrirFormulario(registro = null) {
  const cfg = RECURSOS[vistaActual];
  editandoId = registro ? registro.id : null;
  document.getElementById("dialogoTitulo").textContent = `${registro ? "Editar" : "Agregar"} ${cfg.singular}`;
  document.getElementById("campos").innerHTML = cfg.campos
    .map((c) => {
      const val = registro
        ? c.n === "tipoDocumento"
          ? tipoDocumentoDe(registro)
          : registro[c.n]
        : c.defecto?.();
      return campoHTML(c, val);
    })
    .join("");
  for (const c of cfg.campos) {
    const obtenerModo = modoEntradaCampo(c);
    const el = document.getElementById(`campo_${c.n}`);
    if (obtenerModo && el) restringirEntradaNumerica(el, obtenerModo);
  }
  const selTipo = document.getElementById("campo_tipoDocumento");
  if (selTipo) {
    selTipo.addEventListener("change", actualizarAtributosDocumento);
    actualizarAtributosDocumento();
  }
  const selNivel = document.getElementById("campo_nivel");
  if (selNivel) {
    selNivel.addEventListener("change", actualizarAtributosDuracion);
    actualizarAtributosDuracion();
  }
  errorForm.hidden = true;
  dialogo.showModal();
}

document.getElementById("btnNuevo").addEventListener("click", () => abrirFormulario());
document.getElementById("cancelar").addEventListener("click", () => dialogo.close());

function normalizar(c, v) {
  if (c.num) {
    const t = v.trim();
    if (t === "") return NaN;
    const re = c.entero ? /^\d+$/ : /^\d+(?:\.\d+)?$/;
    return re.test(t) ? Number(t) : NaN;
  }
  if (c.bool) return v === "true";
  if (c.fk) return /^\d+$/.test(v) ? Number(v) : v; // los ids viejos son números, los nuevos texto
  if (c.tipo === "email") return v.trim().toLowerCase();
  if (c.mayus) return v.replace(/\s+/g, " ").trim().toUpperCase();
  if (c.tipo === "textarea") return v.replace(/\s+/g, " ").trim();
  return v.replace(/\s+/g, " ").trim(); // quita espacios sobrantes
}

function leerFormulario(cfg) {
  const cuerpo = {};
  for (const c of cfg.campos) cuerpo[c.n] = normalizar(c, formulario.querySelector(`[name="${c.n}"]`).value);
  if (cuerpo.tipoDocumento === "Pasaporte" && typeof cuerpo.documento === "string") {
    cuerpo.documento = cuerpo.documento.toUpperCase();
  }
  return cuerpo;
}

// Devuelve la lista de errores (vacía si todo está bien).
function validar(recurso, cuerpo, idActual) {
  const cfg = RECURSOS[recurso];
  const original = idActual != null ? buscar(recurso, idActual) : null;
  const cambio = (campo) => !original || String(original[campo]) !== String(cuerpo[campo]);
  const errores = [];

  for (const c of cfg.campos) {
    const v = cuerpo[c.n];
    const error = (msg) => errores.push(`${c.t}: ${msg}`);
    if (c.bool) continue;

    if (c.num) {
      if (!Number.isFinite(v)) { error("solo permite números válidos."); continue; }
      const mn = resolver(c.min), mx = resolver(c.max);
      if (mn != null && v < mn) error(`debe ser mayor o igual a ${mn}.`);
      if (mx != null && v > mx) error(`debe ser menor o igual a ${mx}.`);
      if (c.entero && !Number.isInteger(v)) error("debe ser un número entero.");
      if (c.decimales != null) {
        const f = 10 ** c.decimales;
        if (Math.abs(v * f - Math.round(v * f)) > 1e-9) error(`admite máximo ${c.decimales} decimal${c.decimales > 1 ? "es" : ""}.`);
      }
      continue;
    }

    if (c.tipo === "select") {
      if (c.fk) {
        if (v === "" || !buscar(c.ref, v)) error("selecciona un registro existente.");
      } else if (!resolver(c.opciones).some(([x]) => String(x) === String(v))) {
        error("opción no válida.");
      }
      continue;
    }

    if (v === "") { error("es obligatorio."); continue; }

    if (c.tipo === "date") {
      if (!fechaReal(v)) { error("no es una fecha válida."); continue; }
      const mn = resolver(c.min), mx = resolver(c.max);
      if ((mn && v < mn) || (mx && v > mx)) error(`${c.ayuda ?? `debe estar entre ${mn ?? "…"} y ${mx ?? "…"}`}.`);
      continue;
    }

    const antes = errores.length;
    if (c.n === "documento") {
      const esPasaporte = cuerpo.tipoDocumento === "Pasaporte";
      const [mn, mx] = esPasaporte ? [5, 15] : [5, 12];
      if (v.length < mn || v.length > mx) {
        error(`debe tener entre ${mn} y ${mx} ${esPasaporte ? "caracteres" : "dígitos"} (tiene ${v.length}).`);
      } else if (esPasaporte && !/^[A-Za-z0-9]{5,15}$/.test(v)) {
        error("en Pasaporte solo permite letras y números (5 a 15 caracteres).");
      } else if (!esPasaporte && !/^[0-9]{5,12}$/.test(v)) {
        error("solo números, entre 5 y 12 dígitos.");
      }
      if (errores.length === antes && c.unico) {
        const repetido = datos[recurso].some(
          (x) => String(x.id) !== String(idActual) && String(x[c.n] ?? "").trim().toLowerCase() === v.toLowerCase()
        );
        if (repetido) error("ya existe otro registro con este valor.");
      }
      continue;
    }

    if (c.largo) {
      const [mn, mx] = c.largo;
      if (v.length < mn || v.length > mx) {
        error(mn === mx ? `debe tener exactamente ${mn} caracteres.` : `debe tener entre ${mn} y ${mx} caracteres (tiene ${v.length}).`);
      }
    }
    if (errores.length > antes) continue; // ya falló el largo: no repetir otros errores del mismo campo
    if (c.patron && !PATRONES[c.patron].re.test(v)) error(`${PATRONES[c.patron].msg}.`);
    if (c.pattern && !new RegExp(`^(?:${c.pattern})$`, "u").test(v)) error(`${c.title}.`);
    if (c.n === "telefono" && TEL_REPETIDO_RE.test(v)) error("no puede tener todos los dígitos iguales.");
    if (c.tipo === "email" && !EMAIL_RE.test(v)) error("formato no válido (ejemplo: nombre@dominio.com).");
    if (c.unico) {
      const repetido = datos[recurso].some(
        (x) => String(x.id) !== String(idActual) && String(x[c.n] ?? "").trim().toLowerCase() === v.toLowerCase()
      );
      if (repetido) error("ya existe otro registro con este valor.");
    }
  }

  // Reglas que cruzan varios campos o recursos (solo si los campos individuales están bien)
  if (!errores.length && cfg.reglas) errores.push(...cfg.reglas(cuerpo, { idActual, cambio }));
  return errores;
}

formulario.addEventListener("submit", async (e) => {
  e.preventDefault();
  const recurso = vistaActual;
  const cuerpo = leerFormulario(RECURSOS[recurso]);
  const editando = editandoId !== null;
  const boton = document.getElementById("guardar");
  boton.disabled = true;
  boton.textContent = "Guardando…";
  errorForm.hidden = true;
  try {
    await cargarDatos(); // datos al día antes de validar duplicados
    const errores = validar(recurso, cuerpo, editandoId);
    if (errores.length) {
      errorForm.innerHTML = errores.map((m) => esc(m)).join("<br>");
      errorForm.hidden = false;
      return;
    }
    const ruta = `/${recurso}${editando ? `/${encodeURIComponent(editandoId)}` : ""}`;
    const r = await apiFetch(ruta, {
      method: editando ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(editando ? { ...cuerpo, id: editandoId } : cuerpo),
    });
    if (!r.ok) {
      const errBody = await r.json().catch(() => ({}));
      throw new Error(errBody.error || `HTTP ${r.status}`);
    }
    await recargar();
    dialogo.close();
    aviso("Guardado.");
  } catch (err) {
    errorForm.textContent = err?.message && !err.message.startsWith("HTTP ") ? err.message : "No se pudo guardar. Verifica que el servidor esté corriendo e inténtalo de nuevo.";
    errorForm.hidden = false;
  } finally {
    boton.disabled = false;
    boton.textContent = "Guardar";
  }
});

/* ---------- Eliminar ---------- */
const dialogoEliminar = document.getElementById("dialogoEliminar");

function pedirEliminar(registro) {
  const cfg = RECURSOS[vistaActual];
  // Bloqueo en interfaz: las calificaciones no se eliminan para conservar la auditoría e historial académico.
  if (cfg.noEliminable) {
    aviso("Las calificaciones no se pueden eliminar porque forman parte del historial académico oficial.", true);
    return;
  }
  const motivos = [];
  for (const [recurso, campo, singular, plural] of cfg.dependencias) {
    const n = datos[recurso].filter((x) => String(x[campo]) === String(registro.id)).length;
    if (n) motivos.push(`${n} ${n === 1 ? singular : plural}`);
  }
  if (motivos.length) {
    aviso(`No se puede eliminar: tiene registros relacionados (${motivos.join(", ")}). Primero elimina o reasigna esas relaciones.`, true);
    return;
  }
  porEliminar = { recurso: vistaActual, id: registro.id };
  document.getElementById("eliminarTitulo").textContent = `Eliminar ${cfg.singular}`;
  document.getElementById("textoEliminar").textContent = `Borrado suave: se ocultará ${cfg.etiqueta(registro)} de las listas activas, conservando su registro marcado como eliminado en la base de datos.`;
  dialogoEliminar.returnValue = "";
  dialogoEliminar.showModal();
}

dialogoEliminar.addEventListener("close", async () => {
  const pendiente = porEliminar;
  porEliminar = null;
  if (dialogoEliminar.returnValue !== "ok" || !pendiente) return;
  if (RECURSOS[pendiente.recurso]?.noEliminable) return;
  try {
    const r = await apiFetch(`/${pendiente.recurso}/${encodeURIComponent(pendiente.id)}`, { method: "DELETE" });
    if (!r.ok) {
      const errBody = await r.json().catch(() => ({}));
      throw new Error(errBody.error || `HTTP ${r.status}`);
    }
    await recargar();
    aviso("Registro eliminado (borrado suave).");
  } catch (err) {
    aviso(err?.message && !err.message.startsWith("HTTP ") ? err.message : "No se pudo eliminar. Verifica que el servidor esté corriendo e inténtalo de nuevo.", true);
  }
});

/* ---------- Autenticación (Login / Registro / Logout) ---------- */
const pantallaAuth = document.getElementById("pantallaAuth");
const formAuth = document.getElementById("formAuth");
const errorAuth = document.getElementById("errorAuth");
const tabLogin = document.getElementById("tabLogin");
const tabRegistro = document.getElementById("tabRegistro");
const grupoAuthNombre = document.getElementById("grupoAuthNombre");
const authNombre = document.getElementById("authNombre");
const authTitulo = document.getElementById("authTitulo");
const btnAuthEnviar = document.getElementById("btnAuthEnviar");
const sesionBox = document.getElementById("sesionBox");
const sesionNombre = document.getElementById("sesionNombre");
const sesionRol = document.getElementById("sesionRol");
const btnSalir = document.getElementById("btnSalir");

let modoAuth = "login";

function cambiarModoAuth(modo) {
  modoAuth = modo;
  const esReg = modo === "register";
  tabLogin.setAttribute("aria-pressed", String(!esReg));
  tabRegistro.setAttribute("aria-pressed", String(esReg));
  grupoAuthNombre.hidden = !esReg;
  authNombre.required = esReg;
  authTitulo.textContent = esReg ? "Crear cuenta (Aprendiz)" : "Iniciar sesión";
  btnAuthEnviar.textContent = esReg ? "Registrarse" : "Entrar";
  errorAuth.hidden = true;
}

tabLogin?.addEventListener("click", () => cambiarModoAuth("login"));
tabRegistro?.addEventListener("click", () => cambiarModoAuth("register"));

function actualizarPanelSesion() {
  if (sesion.usuario) {
    sesionNombre.textContent = sesion.usuario.nombre;
    sesionRol.textContent = `Rol: ${sesion.usuario.rol}`;
    sesionBox.hidden = false;
    pantallaAuth.hidden = true;
  } else {
    sesionBox.hidden = true;
    pantallaAuth.hidden = false;
  }
}

function limpiarSesion(mensaje = "") {
  guardarToken(null);
  sesion.usuario = null;
  sesion.permisos = {};
  datos = {};
  actualizarPanelSesion();
  if (mensaje) {
    errorAuth.textContent = mensaje;
    errorAuth.hidden = false;
  }
}

formAuth?.addEventListener("submit", async (e) => {
  e.preventDefault();
  errorAuth.hidden = true;
  btnAuthEnviar.disabled = true;
  btnAuthEnviar.textContent = modoAuth === "register" ? "Creando cuenta…" : "Verificando…";
  try {
    const payload = {
      correo: document.getElementById("authCorreo").value.trim().toLowerCase(),
      password: document.getElementById("authPassword").value,
    };
    if (modoAuth === "register") payload.nombre = authNombre.value.trim();

    const r = await fetch(`${API}/auth/${modoAuth}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);

    guardarToken(body.token);
    sesion.usuario = body.usuario;
    sesion.permisos = body.permisos || {};
    formAuth.reset();
    actualizarPanelSesion();
    if (await cargar()) ir(location.hash.slice(1) || "resumen");
    aviso(`Bienvenido, ${sesion.usuario.nombre} (${sesion.usuario.rol}).`);
  } catch (err) {
    errorAuth.textContent = err?.message || "No se pudo iniciar sesión.";
    errorAuth.hidden = false;
  } finally {
    btnAuthEnviar.disabled = false;
    btnAuthEnviar.textContent = modoAuth === "register" ? "Registrarse" : "Entrar";
  }
});

btnSalir?.addEventListener("click", async () => {
  try {
    if (sesion.token) await apiFetch("/auth/logout", { method: "POST" });
  } catch {}
  limpiarSesion();
  aviso("Sesión cerrada.");
});

/* ---------- Inicio ---------- */
(async () => {
  const tokenGuardado = leerTokenGuardado();
  if (tokenGuardado) {
    sesion.token = tokenGuardado;
    try {
      const r = await fetch(`${API}/auth/me`, {
        headers: { Authorization: `Bearer ${tokenGuardado}` },
      });
      if (r.ok) {
        const body = await r.json();
        sesion.usuario = body.usuario;
        sesion.permisos = body.permisos || {};
        actualizarPanelSesion();
        if (await cargar()) ir(location.hash.slice(1) || "resumen");
        return;
      }
    } catch {}
  }
  limpiarSesion();
})();