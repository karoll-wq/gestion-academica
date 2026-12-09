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
};
for (const p of Object.values(PATRONES)) p.re = new RegExp(`^(?:${p.src})$`, "u");
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function fechaReal(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

let datos = {};
let vistaActual = "resumen";
let editandoId = null; // null = se está creando
let porEliminar = null;

function buscar(recurso, id) {
  return (datos[recurso] || []).find((x) => String(x.id) === String(id));
}

function chipNota(n) {
  return n >= 4 ? etiqueta("Alto", "ok") : n >= 3 ? etiqueta("Aceptable", "alerta") : etiqueta("En riesgo", "off");
}

/* ---------- Opciones para los selectores ---------- */
const ESTADO_BOOL = [[true, "Activo"], [false, "Inactivo"]];
const ESTADO_TEXTO = [["Activo", "Activo"], ["Inactivo", "Inactivo"]];
const opAprendices = () => datos.aprendices.map((a) => [a.id, `${nombreCompleto(a)} (${a.documento})`]);
const opInstructores = () => datos.instructores.map((i) => [i.id, nombreCompleto(i)]);
const opCursos = () => datos.cursos.map((c) => [c.id, c.nombre]);
const opMatriculas = () =>
  datos.matriculas.map((m) => [
    m.id,
    `${nombreCompleto(buscar("aprendices", m.aprendizId))} en ${buscar("cursos", m.cursoId)?.nombre ?? "curso eliminado"}`,
  ]);

/* ---------- Campos compartidos (mismos límites en todos los recursos) ---------- */
const F_DOCUMENTO = { n: "documento", t: "Documento", tipo: "text", inputmode: "numeric", pattern: "[0-9]{5,12}", title: "solo números, entre 5 y 12 dígitos", largo: [5, 12], unico: true };
const F_NOMBRES = { n: "nombres", t: "Nombres", tipo: "text", patron: "nombre", largo: [2, 50] };
const F_APELLIDOS = { n: "apellidos", t: "Apellidos", tipo: "text", patron: "nombre", largo: [2, 50] };
const F_CORREO = { n: "correo", t: "Correo", tipo: "email", largo: [5, 100], unico: true };

/* ---------- Configuración de cada recurso ---------- */
const RECURSOS = {
  programas: {
    titulo: "Programas",
    singular: "programa",
    subtitulo: "Programas de formación disponibles.",
    etiqueta: (r) => `el programa ${r.nombre}`,
    columnas: [
      ["Programa", (r) => `${esc(r.nombre)}<small>${esc(r.codigo)}</small>`],
      ["Nivel", (r) => esc(r.nivel)],
      ["Duración", (r) => `${esc(r.duracion)} meses`],
      ["Estado", (r) => estado(r.estado)],
    ],
    campos: [
      { n: "nombre", t: "Nombre", tipo: "text", ancho: true, largo: [3, 100] },
      { n: "codigo", t: "Código", tipo: "text", patron: "codigo", largo: [3, 20], mayus: true, unico: true },
      { n: "nivel", t: "Nivel", tipo: "select", opciones: [["Tecnólogo", "Tecnólogo"], ["Técnico", "Técnico"]] },
      { n: "duracion", t: "Duración (meses)", tipo: "number", min: 1, max: 60, entero: true, num: true },
      { n: "estado", t: "Estado", tipo: "select", opciones: ESTADO_BOOL, bool: true },
    ],
    dependencias: [],
  },
  aprendices: {
    titulo: "Aprendices",
    singular: "aprendiz",
    subtitulo: "Personas inscritas en formación.",
    etiqueta: (r) => `a ${nombreCompleto(r)}`,
    columnas: [
      ["Aprendiz", (r) => `${esc(nombreCompleto(r))}<small>CC ${esc(r.documento)}</small>`],
      ["Contacto", (r) => `${esc(r.correo)}<small>${esc(r.telefono)}</small>`],
      ["Nacimiento", (r) => esc(r.fechaNacimiento)],
      ["Ciudad", (r) => esc(r.ciudad)],
      ["Estado", (r) => estado(r.estado)],
    ],
    campos: [
      F_DOCUMENTO,
      F_NOMBRES,
      F_APELLIDOS,
      F_CORREO,
      { n: "telefono", t: "Teléfono", tipo: "tel", inputmode: "numeric", pattern: "[0-9]{10}", title: "10 dígitos, sin espacios", largo: [10, 10] },
      { n: "fechaNacimiento", t: "Fecha de nacimiento", tipo: "date", min: () => haceAnios(100), max: () => haceAnios(14), ayuda: "el aprendiz debe tener entre 14 y 100 años" },
      { n: "ciudad", t: "Ciudad", tipo: "text", patron: "lugar", largo: [2, 60] },
      { n: "estado", t: "Estado", tipo: "select", opciones: ESTADO_TEXTO },
    ],
    dependencias: [["matriculas", "aprendizId", "matrícula", "matrículas"]],
  },
  instructores: {
    titulo: "Instructores",
    singular: "instructor",
    subtitulo: "Equipo docente y su especialidad.",
    etiqueta: (r) => `a ${nombreCompleto(r)}`,
    columnas: [
      ["Instructor", (r) => `${esc(nombreCompleto(r))}<small>CC ${esc(r.documento)}</small>`],
      ["Correo", (r) => esc(r.correo)],
      ["Especialidad", (r) => esc(r.especialidad)],
      ["Estado", (r) => estado(r.estado)],
    ],
    campos: [
      F_DOCUMENTO,
      F_NOMBRES,
      F_APELLIDOS,
      F_CORREO,
      { n: "especialidad", t: "Especialidad", tipo: "text", largo: [3, 100] },
      { n: "estado", t: "Estado", tipo: "select", opciones: ESTADO_BOOL, bool: true },
    ],
    dependencias: [["cursos", "instructorId", "curso", "cursos"]],
  },
  cursos: {
    titulo: "Cursos",
    singular: "curso",
    subtitulo: "Oferta de cursos con su instructor.",
    etiqueta: (r) => `el curso ${r.nombre}`,
    columnas: [
      ["Curso", (r) => `${esc(r.nombre)}<small>${esc(r.descripcion)}</small>`],
      ["Horas", (r) => esc(r.horas)],
      ["Instructor", (r) => esc(nombreCompleto(buscar("instructores", r.instructorId)))],
      ["Estado", (r) => estado(r.estado)],
    ],
    campos: [
      { n: "nombre", t: "Nombre", tipo: "text", ancho: true, largo: [3, 100] },
      { n: "descripcion", t: "Descripción", tipo: "textarea", ancho: true, largo: [5, 255] },
      { n: "horas", t: "Horas", tipo: "number", min: 1, max: 2000, entero: true, num: true },
      { n: "instructorId", t: "Instructor", tipo: "select", opciones: opInstructores, fk: true, ref: "instructores" },
      { n: "estado", t: "Estado", tipo: "select", opciones: [["Disponible", "Disponible"], ["No disponible", "No disponible"]] },
    ],
    dependencias: [["matriculas", "cursoId", "matrícula", "matrículas"]],
    reglas: (d, { cambio }) => {
      const i = buscar("instructores", d.instructorId);
      return i && cambio("instructorId") && i.estado !== true ? ["Instructor: el instructor seleccionado está inactivo."] : [];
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
    subtitulo: "Notas registradas por matrícula (escala de 0 a 5).",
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
      { n: "nota", t: "Nota (0 a 5)", tipo: "number", min: 0, max: 5, step: 0.1, decimales: 1, num: true },
      { n: "fecha", t: "Fecha", tipo: "date", defecto: hoy, min: FECHA_MIN, max: hoy },
      { n: "observacion", t: "Observación", tipo: "text", ancho: true, largo: [3, 200] },
    ],
    dependencias: [],
    reglas: (d) => {
      const m = buscar("matriculas", d.matriculaId);
      return m && m.fechaMatricula && d.fecha < m.fechaMatricula
        ? [`Fecha: no puede ser anterior a la fecha de matrícula (${m.fechaMatricula}).`]
        : [];
    },
  },
};

/* ---------- Carga de datos ---------- */
async function cargarDatos() {
  const nombres = Object.keys(RECURSOS);
  const respuestas = await Promise.all(
    nombres.map(async (n) => {
      const r = await fetch(`${API}/${n}`);
      if (!r.ok) throw new Error(n);
      return r.json();
    })
  );
  nombres.forEach((n, i) => (datos[n] = respuestas[i]));
}

async function cargar() {
  const api = document.getElementById("estadoApi");
  try {
    await cargarDatos();
    api.textContent = "Servidor conectado";
    api.className = "estado-api ok";
    return true;
  } catch (e) {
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
  document.getElementById("titulo").textContent = cfg.titulo;
  document.getElementById("subtitulo").textContent = cfg.subtitulo;
  document.getElementById("buscador").hidden = false;
  const nuevo = document.getElementById("btnNuevo");
  nuevo.hidden = false;
  nuevo.textContent = `Agregar ${cfg.singular}`;

  const q = filtro.trim().toLowerCase();
  const filas = datos[vistaActual].filter((r) => {
    if (!q) return true;
    const texto = cfg.columnas.map(([, f]) => f(r).replace(/<[^>]*>/g, " ")).join(" ").toLowerCase();
    return texto.includes(q);
  });

  const cuerpo = filas.length
    ? filas.map((r) => `<tr>${cfg.columnas.map(([t, f]) => `<td data-label="${esc(t)}"><div class="celda">${f(r)}</div></td>`).join("")}
        <td class="acciones" data-label="Acciones">
          <button class="btn-fila" data-accion="editar" data-id="${esc(r.id)}" aria-label="Editar ${esc(cfg.singular)}">Editar</button>
          <button class="btn-fila peligro-texto" data-accion="eliminar" data-id="${esc(r.id)}" aria-label="Eliminar ${esc(cfg.singular)}">Eliminar</button>
        </td></tr>`).join("")
    : `<tr><td colspan="${cfg.columnas.length + 1}" class="vacio">${
        q ? `No hay resultados para “${esc(filtro)}”. Prueba con otra palabra.`
          : `Todavía no hay ${cfg.titulo.toLowerCase()}. Usa “Agregar ${cfg.singular}” para crear el primero.`}</td></tr>`;

  document.getElementById("vista").innerHTML = `
    <div class="tabla-caja"><table>
      <caption>${filas.length} de ${datos[vistaActual].length} registros</caption>
      <thead><tr>${cfg.columnas.map(([t]) => `<th scope="col">${t}</th>`).join("")}<th scope="col">Acciones</th></tr></thead>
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
  const a = {
    min: resolver(c.min),
    max: resolver(c.max),
    step: c.step,
    pattern: c.pattern ?? (c.patron ? PATRONES[c.patron].src : null),
    title: c.title ?? (c.patron ? PATRONES[c.patron].msg : null),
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
    control = `<textarea ${base} ${atributos(c, ["minlength", "maxlength"])} rows="3">${esc(valor)}</textarea>`;
  } else {
    const extra = atributos(c, ["min", "max", "step", "pattern", "title", "inputmode", "minlength", "maxlength"]);
    control = `<input type="${c.tipo}" ${base} ${extra} value="${esc(valor)}">`;
  }
  return `<div class="campo${c.ancho ? " ancho" : ""}"><label for="${id}">${c.t}</label>${control}</div>`;
}

function abrirFormulario(registro = null) {
  const cfg = RECURSOS[vistaActual];
  editandoId = registro ? registro.id : null;
  document.getElementById("dialogoTitulo").textContent = `${registro ? "Editar" : "Agregar"} ${cfg.singular}`;
  document.getElementById("campos").innerHTML = cfg.campos
    .map((c) => campoHTML(c, registro ? registro[c.n] : c.defecto?.()))
    .join("");
  errorForm.hidden = true;
  dialogo.showModal();
}

document.getElementById("btnNuevo").addEventListener("click", () => abrirFormulario());
document.getElementById("cancelar").addEventListener("click", () => dialogo.close());

function normalizar(c, v) {
  if (c.num) return v.trim() === "" ? NaN : Number(v);
  if (c.bool) return v === "true";
  if (c.fk) return /^\d+$/.test(v) ? Number(v) : v; // los ids viejos son números, los nuevos texto
  if (c.tipo === "email") return v.trim().toLowerCase();
  if (c.mayus) return v.replace(/\s+/g, " ").trim().toUpperCase();
  if (c.tipo === "textarea") return v.trim();
  return v.replace(/\s+/g, " ").trim(); // quita espacios sobrantes
}

function leerFormulario(cfg) {
  const cuerpo = {};
  for (const c of cfg.campos) cuerpo[c.n] = normalizar(c, formulario.querySelector(`[name="${c.n}"]`).value);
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
      if (!Number.isFinite(v)) { error("debe ser un número."); continue; }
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
    if (c.largo) {
      const [mn, mx] = c.largo;
      if (v.length < mn || v.length > mx) {
        error(mn === mx ? `debe tener exactamente ${mn} caracteres.` : `debe tener entre ${mn} y ${mx} caracteres (tiene ${v.length}).`);
      }
    }
    if (errores.length > antes) continue; // ya falló el largo: no repetir otros errores del mismo campo
    if (c.patron && !PATRONES[c.patron].re.test(v)) error(`${PATRONES[c.patron].msg}.`);
    if (c.pattern && !new RegExp(`^(?:${c.pattern})$`, "u").test(v)) error(`${c.title}.`);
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
    const url = `${API}/${recurso}${editando ? `/${encodeURIComponent(editandoId)}` : ""}`;
    const r = await fetch(url, {
      method: editando ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(editando ? { ...cuerpo, id: editandoId } : cuerpo),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    await recargar();
    dialogo.close();
    aviso("Guardado.");
  } catch {
    errorForm.textContent = "No se pudo guardar. Verifica que el servidor esté corriendo e inténtalo de nuevo.";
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
  for (const [recurso, campo, singular, plural] of cfg.dependencias) {
    const n = datos[recurso].filter((x) => String(x[campo]) === String(registro.id)).length;
    if (n) {
      aviso(n === 1
        ? `No se puede eliminar: hay 1 ${singular} que depende de este registro. Primero elimínala.`.replace("elimínala", singular === "curso" ? "elimínalo" : "elimínala")
        : `No se puede eliminar: hay ${n} ${plural} que dependen de este registro. Primero elimínalos.`.replace("elimínalos", plural === "cursos" ? "elimínalos" : "elimínalas"), true);
      return;
    }
  }
  porEliminar = { recurso: vistaActual, id: registro.id };
  document.getElementById("eliminarTitulo").textContent = `Eliminar ${cfg.singular}`;
  document.getElementById("textoEliminar").textContent = `Se eliminará ${cfg.etiqueta(registro)}. Esta acción no se puede deshacer.`;
  dialogoEliminar.returnValue = "";
  dialogoEliminar.showModal();
}

dialogoEliminar.addEventListener("close", async () => {
  const pendiente = porEliminar;
  porEliminar = null;
  if (dialogoEliminar.returnValue !== "ok" || !pendiente) return;
  try {
    const r = await fetch(`${API}/${pendiente.recurso}/${encodeURIComponent(pendiente.id)}`, { method: "DELETE" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    await recargar();
    aviso("Eliminado.");
  } catch {
    aviso("No se pudo eliminar. Verifica que el servidor esté corriendo e inténtalo de nuevo.", true);
  }
});

/* ---------- Inicio ---------- */
(async () => {
  if (await cargar()) ir(location.hash.slice(1) || "resumen");
})();