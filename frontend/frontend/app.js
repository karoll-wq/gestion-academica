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
      { n: "nombre", t: "Nombre", tipo: "text", ancho: true },
      { n: "codigo", t: "Código", tipo: "text" },
      { n: "nivel", t: "Nivel", tipo: "select", opciones: [["Tecnólogo", "Tecnólogo"], ["Técnico", "Técnico"]] },
      { n: "duracion", t: "Duración (meses)", tipo: "number", min: 1, num: true },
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
      { n: "documento", t: "Documento", tipo: "text", inputmode: "numeric", pattern: "[0-9]{5,12}", title: "Solo números, entre 5 y 12 dígitos" },
      { n: "nombres", t: "Nombres", tipo: "text" },
      { n: "apellidos", t: "Apellidos", tipo: "text" },
      { n: "correo", t: "Correo", tipo: "email" },
      { n: "telefono", t: "Teléfono", tipo: "tel", inputmode: "numeric", pattern: "[0-9]{10}", title: "10 dígitos, sin espacios" },
      { n: "fechaNacimiento", t: "Fecha de nacimiento", tipo: "date" },
      { n: "ciudad", t: "Ciudad", tipo: "text" },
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
      { n: "documento", t: "Documento", tipo: "text", inputmode: "numeric", pattern: "[0-9]{5,12}", title: "Solo números, entre 5 y 12 dígitos" },
      { n: "nombres", t: "Nombres", tipo: "text" },
      { n: "apellidos", t: "Apellidos", tipo: "text" },
      { n: "correo", t: "Correo", tipo: "email" },
      { n: "especialidad", t: "Especialidad", tipo: "text" },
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
      { n: "nombre", t: "Nombre", tipo: "text", ancho: true },
      { n: "descripcion", t: "Descripción", tipo: "textarea", ancho: true },
      { n: "horas", t: "Horas", tipo: "number", min: 1, num: true },
      { n: "instructorId", t: "Instructor", tipo: "select", opciones: opInstructores, fk: true },
      { n: "estado", t: "Estado", tipo: "select", opciones: [["Disponible", "Disponible"], ["No disponible", "No disponible"]] },
    ],
    dependencias: [["matriculas", "cursoId", "matrícula", "matrículas"]],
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
      { n: "aprendizId", t: "Aprendiz", tipo: "select", opciones: opAprendices, fk: true, ancho: true },
      { n: "cursoId", t: "Curso", tipo: "select", opciones: opCursos, fk: true, ancho: true },
      { n: "fechaMatricula", t: "Fecha de matrícula", tipo: "date", defecto: hoy },
      { n: "estado", t: "Estado", tipo: "select", opciones: [["Matriculado", "Matriculado"], ["Retirado", "Retirado"]] },
    ],
    dependencias: [["calificaciones", "matriculaId", "calificación", "calificaciones"]],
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
      { n: "matriculaId", t: "Matrícula", tipo: "select", opciones: opMatriculas, fk: true, ancho: true },
      { n: "nota", t: "Nota (0 a 5)", tipo: "number", min: 0, max: 5, step: 0.1, num: true },
      { n: "fecha", t: "Fecha", tipo: "date", defecto: hoy },
      { n: "observacion", t: "Observación", tipo: "text", ancho: true },
    ],
    dependencias: [],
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
  vistaActual === "resumen" ? pintarResumen() : pintarTabla(document.getElementById("busqueda").value);
}

/* ---------- Menú ---------- */
function pintarMenu() {
  const items = [["resumen", "Resumen", null], ...Object.entries(RECURSOS).map(([k, v]) => [k, v.titulo, datos[k]?.length])];
  document.getElementById("menu").innerHTML = items
    .map(([k, t, n]) => `<li><button data-vista="${k}" ${k === vistaActual ? 'aria-current="page"' : ""}>
        <span>${t}</span>${n != null ? `<span class="cuenta">${n}</span>` : ""}</button></li>`)
    .join("");
}

document.getElementById("menu").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-vista]");
  if (b) ir(b.dataset.vista);
});

/* ---------- Vistas ---------- */
function ir(vista) {
  vistaActual = RECURSOS[vista] || vista === "resumen" ? vista : "resumen";
  history.replaceState(null, "", `#${vistaActual}`);
  document.getElementById("busqueda").value = "";
  pintarMenu();
  vistaActual === "resumen" ? pintarResumen() : pintarTabla();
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
  if (vistaActual !== "resumen") pintarTabla(e.target.value);
});

document.getElementById("vista").addEventListener("click", (e) => {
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

function campoHTML(c, valor) {
  const id = `campo_${c.n}`;
  const base = `id="${id}" name="${c.n}" required`;
  let control;
  if (c.tipo === "select") {
    const ops = typeof c.opciones === "function" ? c.opciones() : c.opciones;
    const vacio = c.fk ? `<option value="">Selecciona una opción</option>` : "";
    control = `<select ${base}>${vacio}${ops
      .map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(valor) ? " selected" : ""}>${esc(l)}</option>`)
      .join("")}</select>`;
  } else if (c.tipo === "textarea") {
    control = `<textarea ${base} rows="3">${esc(valor)}</textarea>`;
  } else {
    const extra = ["min", "max", "step", "pattern", "title", "inputmode"]
      .filter((k) => c[k] != null)
      .map((k) => `${k}="${esc(c[k])}"`)
      .join(" ");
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

function leerFormulario(cfg) {
  const cuerpo = {};
  for (const c of cfg.campos) {
    let v = formulario.querySelector(`[name="${c.n}"]`).value;
    if (c.num) v = Number(v);
    else if (c.bool) v = v === "true";
    else if (c.fk) v = /^\d+$/.test(v) ? Number(v) : v; // los ids viejos son números, los nuevos texto
    else v = v.trim();
    cuerpo[c.n] = v;
  }
  return cuerpo;
}

formulario.addEventListener("submit", async (e) => {
  e.preventDefault();
  const recurso = vistaActual;
  const cuerpo = leerFormulario(RECURSOS[recurso]);
  const editando = editandoId !== null;
  const boton = document.getElementById("guardar");
  boton.disabled = true;
  boton.textContent = "Guardando…";
  try {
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