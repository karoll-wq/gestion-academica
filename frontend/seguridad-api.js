/**
 * Reglas de validación, filtrado de campos (anti-Mass Assignment),
 * integridad referencial y control de tasa (rate limiting) en servidor.
 */

const COLECCIONES = new Set([
  "programas",
  "aprendices",
  "instructores",
  "cursos",
  "matriculas",
  "calificaciones",
]);

const LETRAS = "A-Za-zÁÉÍÓÚÜÑáéíóúüñ";
const RE_NOMBRE = new RegExp(`^(?:[${LETRAS}]+(?:[ '’\\-][${LETRAS}]+)*)$`, "u");
const RE_LUGAR = new RegExp(`^(?:[${LETRAS}]+(?:[ '’.\\-]+[${LETRAS}]+)*\\.?)$`, "u");
const RE_CODIGO = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const RE_DOC = /^[0-9]{5,12}$/;
const RE_TEL = /^[0-9]{10}$/;
const FECHA_MIN = "2000-01-01";

function hoyIso() {
  return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function haceAnios(n) {
  const d = new Date();
  d.setFullYear(d.getFullYear() - n);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function esFechaReal(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function textoLimpio(v, maxLen = 255) {
  if (typeof v !== "string") return null;
  const limpio = v.replace(/\s+/g, " ").trim();
  return limpio.length <= maxLen ? limpio : null;
}

const ESQUEMAS = {
  programas: {
    campos: ["nombre", "codigo", "nivel", "duracion", "estado"],
    dependencias: [],
    unicos: ["codigo"],
    validar(d) {
      const errs = [];
      if (typeof d.nombre !== "string" || d.nombre.trim().length < 3 || d.nombre.trim().length > 100)
        errs.push("Nombre inválido (3-100 caracteres).");
      if (typeof d.codigo !== "string" || d.codigo.length < 3 || d.codigo.length > 20 || !RE_CODIGO.test(d.codigo))
        errs.push("Código inválido.");
      if (!["Tecnólogo", "Técnico"].includes(d.nivel)) errs.push("Nivel inválido.");
      if (!Number.isInteger(d.duracion) || d.duracion < 1 || d.duracion > 60)
        errs.push("Duración inválida (entero 1-60).");
      if (typeof d.estado !== "boolean") errs.push("Estado debe ser booleano.");
      return errs;
    },
  },
  aprendices: {
    campos: ["documento", "nombres", "apellidos", "correo", "telefono", "fechaNacimiento", "ciudad", "estado"],
    dependencias: [["matriculas", "aprendizId"]],
    unicos: ["documento", "correo"],
    validar(d) {
      const errs = [];
      if (typeof d.documento !== "string" || !RE_DOC.test(d.documento)) errs.push("Documento inválido (5-12 dígitos).");
      if (typeof d.nombres !== "string" || d.nombres.length < 2 || d.nombres.length > 50 || !RE_NOMBRE.test(d.nombres))
        errs.push("Nombres inválidos.");
      if (typeof d.apellidos !== "string" || d.apellidos.length < 2 || d.apellidos.length > 50 || !RE_NOMBRE.test(d.apellidos))
        errs.push("Apellidos inválidos.");
      if (typeof d.correo !== "string" || d.correo.length < 5 || d.correo.length > 100 || !RE_EMAIL.test(d.correo))
        errs.push("Correo inválido.");
      if (typeof d.telefono !== "string" || !RE_TEL.test(d.telefono)) errs.push("Teléfono inválido (10 dígitos).");
      if (!esFechaReal(d.fechaNacimiento) || d.fechaNacimiento < haceAnios(100) || d.fechaNacimiento > haceAnios(14))
        errs.push("Fecha de nacimiento inválida.");
      if (typeof d.ciudad !== "string" || d.ciudad.length < 2 || d.ciudad.length > 60 || !RE_LUGAR.test(d.ciudad))
        errs.push("Ciudad inválida.");
      if (!["Activo", "Inactivo"].includes(d.estado)) errs.push("Estado inválido.");
      return errs;
    },
  },
  instructores: {
    campos: ["documento", "nombres", "apellidos", "correo", "especialidad", "estado"],
    dependencias: [["cursos", "instructorId"]],
    unicos: ["documento", "correo"],
    validar(d) {
      const errs = [];
      if (typeof d.documento !== "string" || !RE_DOC.test(d.documento)) errs.push("Documento inválido (5-12 dígitos).");
      if (typeof d.nombres !== "string" || d.nombres.length < 2 || d.nombres.length > 50 || !RE_NOMBRE.test(d.nombres))
        errs.push("Nombres inválidos.");
      if (typeof d.apellidos !== "string" || d.apellidos.length < 2 || d.apellidos.length > 50 || !RE_NOMBRE.test(d.apellidos))
        errs.push("Apellidos inválidos.");
      if (typeof d.correo !== "string" || d.correo.length < 5 || d.correo.length > 100 || !RE_EMAIL.test(d.correo))
        errs.push("Correo inválido.");
      if (typeof d.especialidad !== "string" || d.especialidad.trim().length < 3 || d.especialidad.trim().length > 100)
        errs.push("Especialidad inválida.");
      if (typeof d.estado !== "boolean") errs.push("Estado debe ser booleano.");
      return errs;
    },
  },
  cursos: {
    campos: ["nombre", "descripcion", "horas", "instructorId", "estado"],
    dependencias: [["matriculas", "cursoId"]],
    unicos: [],
    validar(d) {
      const errs = [];
      if (typeof d.nombre !== "string" || d.nombre.trim().length < 3 || d.nombre.trim().length > 100)
        errs.push("Nombre de curso inválido.");
      if (typeof d.descripcion !== "string" || d.descripcion.trim().length < 5 || d.descripcion.trim().length > 255)
        errs.push("Descripción inválida.");
      if (!Number.isInteger(d.horas) || d.horas < 1 || d.horas > 2000) errs.push("Horas inválidas (entero 1-2000).");
      if (d.instructorId === undefined || d.instructorId === null || String(d.instructorId).trim() === "")
        errs.push("Instructor obligatorio.");
      if (!["Disponible", "No disponible"].includes(d.estado)) errs.push("Estado de curso inválido.");
      return errs;
    },
  },
  matriculas: {
    campos: ["aprendizId", "cursoId", "fechaMatricula", "estado"],
    dependencias: [["calificaciones", "matriculaId"]],
    unicos: [],
    validar(d) {
      const errs = [];
      if (d.aprendizId === undefined || d.aprendizId === null || String(d.aprendizId).trim() === "")
        errs.push("Aprendiz obligatorio.");
      if (d.cursoId === undefined || d.cursoId === null || String(d.cursoId).trim() === "")
        errs.push("Curso obligatorio.");
      if (!esFechaReal(d.fechaMatricula) || d.fechaMatricula < FECHA_MIN || d.fechaMatricula > hoyIso())
        errs.push("Fecha de matrícula inválida.");
      if (!["Matriculado", "Retirado"].includes(d.estado)) errs.push("Estado de matrícula inválido.");
      return errs;
    },
  },
  calificaciones: {
    campos: ["matriculaId", "nota", "fecha", "observacion"],
    dependencias: [],
    unicos: [],
    validar(d) {
      const errs = [];
      if (d.matriculaId === undefined || d.matriculaId === null || String(d.matriculaId).trim() === "")
        errs.push("Matrícula obligatoria.");
      if (typeof d.nota !== "number" || !Number.isFinite(d.nota) || d.nota < 0 || d.nota > 5)
        errs.push("Nota inválida (0 a 5).");
      else if (Math.abs(d.nota * 10 - Math.round(d.nota * 10)) > 1e-9)
        errs.push("La nota admite máximo 1 decimal.");
      if (!esFechaReal(d.fecha) || d.fecha < FECHA_MIN || d.fecha > hoyIso())
        errs.push("Fecha inválida.");
      if (typeof d.observacion !== "string" || d.observacion.trim().length < 3 || d.observacion.trim().length > 200)
        errs.push("Observación inválida (3-200 caracteres).");
      return errs;
    },
  },
};

function filtrarYNormalizar(recurso, cuerpo, esParcial = false) {
  const esq = ESQUEMAS[recurso];
  const limpio = {};
  for (const campo of esq.campos) {
    if (esParcial && !(campo in cuerpo)) continue;
    let val = cuerpo[campo];
    if (typeof val === "string") {
      val = campo === "descripcion" ? val.trim() : textoLimpio(val, 255) ?? val.trim();
      if (campo === "correo") val = val.toLowerCase();
      if (campo === "codigo") val = val.toUpperCase();
    }
    limpio[campo] = val;
  }
  return limpio;
}

/**
 * Valida esquema, unicidad, llaves foráneas e integridad referencial usando consultas al backend.
 */
async function validarEscritura({ recurso, metodo, id, cuerpo, consultarApi }) {
  const esq = ESQUEMAS[recurso];
  if (!esq) return { status: 404, error: "Colección no válida." };

  const esParcial = metodo === "PATCH";
  const datosLimpios = filtrarYNormalizar(recurso, cuerpo, esParcial);

  if (esParcial && Object.keys(datosLimpios).length === 0) {
    return { status: 400, error: "No se enviaron campos válidos para actualizar." };
  }

  let registroFinal = datosLimpios;
  let actual = null;

  if (metodo === "PUT" || metodo === "PATCH") {
    const listaActual = await consultarApi(`/${recurso}`);
    actual = listaActual.find((x) => String(x.id) === String(id));
    if (!actual) return { status: 404, error: "Registro no encontrado." };
    registroFinal = esParcial ? { ...actual, ...datosLimpios } : { ...datosLimpios, id: actual.id };
  }

  const errores = esq.validar(registroFinal);
  if (errores.length > 0) {
    return { status: 400, error: errores.join(" ") };
  }

  // Unicidad atómica en colección
  if (esq.unicos.length > 0) {
    const lista = await consultarApi(`/${recurso}`);
    for (const campo of esq.unicos) {
      const val = String(registroFinal[campo] ?? "").trim().toLowerCase();
      const duplicado = lista.some(
        (x) => String(x.id) !== String(id ?? "") && String(x[campo] ?? "").trim().toLowerCase() === val
      );
      if (duplicado) {
        return { status: 409, error: `Ya existe un registro con el mismo valor en '${campo}'.` };
      }
    }
  }

  // Validaciones cruzadas y llaves foráneas
  if (recurso === "cursos") {
    const instructores = await consultarApi("/instructores");
    const inst = instructores.find((i) => String(i.id) === String(registroFinal.instructorId));
    if (!inst) return { status: 400, error: "El instructor especificado no existe." };
    const cambioInst = !actual || String(actual.instructorId) !== String(registroFinal.instructorId);
    if (cambioInst && inst.estado !== true) {
      return { status: 400, error: "El instructor seleccionado está inactivo." };
    }
  }

  if (recurso === "matriculas") {
    const [aprendices, cursos, matriculas] = await Promise.all([
      consultarApi("/aprendices"),
      consultarApi("/cursos"),
      consultarApi("/matriculas"),
    ]);
    const repetida = matriculas.some(
      (m) =>
        String(m.id) !== String(id ?? "") &&
        String(m.aprendizId) === String(registroFinal.aprendizId) &&
        String(m.cursoId) === String(registroFinal.cursoId)
    );
    if (repetida) return { status: 409, error: "Este aprendiz ya tiene una matrícula en este curso." };

    const aprendiz = aprendices.find((a) => String(a.id) === String(registroFinal.aprendizId));
    const curso = cursos.find((c) => String(c.id) === String(registroFinal.cursoId));
    if (!aprendiz) return { status: 400, error: "El aprendiz especificado no existe." };
    if (!curso) return { status: 400, error: "El curso especificado no existe." };

    if (registroFinal.estado === "Matriculado") {
      if ((!actual || String(actual.aprendizId) !== String(registroFinal.aprendizId) || actual.estado !== "Matriculado") && aprendiz.estado !== "Activo") {
        return { status: 400, error: "No se puede matricular a un aprendiz inactivo." };
      }
      if ((!actual || String(actual.cursoId) !== String(registroFinal.cursoId) || actual.estado !== "Matriculado") && curso.estado !== "Disponible") {
        return { status: 400, error: "El curso seleccionado no está disponible." };
      }
    }
  }

  if (recurso === "calificaciones") {
    const matriculas = await consultarApi("/matriculas");
    const mat = matriculas.find((m) => String(m.id) === String(registroFinal.matriculaId));
    if (!mat) return { status: 400, error: "La matrícula especificada no existe." };
    if (mat.fechaMatricula && registroFinal.fecha < mat.fechaMatricula) {
      return { status: 400, error: `La fecha no puede ser anterior a la matrícula (${mat.fechaMatricula}).` };
    }
  }

  return { status: 200, payload: esParcial ? datosLimpios : registroFinal };
}

async function validarBorrado({ recurso, id, consultarApi }) {
  const esq = ESQUEMAS[recurso];
  if (!esq) return { status: 404, error: "Colección no válida." };

  const lista = await consultarApi(`/${recurso}`);
  if (!lista.some((x) => String(x.id) === String(id))) {
    return { status: 404, error: "Registro no encontrado." };
  }

  for (const [depRecurso, depCampo] of esq.dependencias) {
    const deps = await consultarApi(`/${depRecurso}`);
    if (deps.some((x) => String(x[depCampo]) === String(id))) {
      return {
        status: 409,
        error: `No se puede eliminar: existen registros en '${depRecurso}' que dependen de este elemento.`,
      };
    }
  }
  return { status: 200 };
}

/**
 * Limitador de tasa por IP usando ventana fija ligera en memoria.
 */
function crearRateLimiter({ ventanaMs = 10_000, maxPeticiones = 150 } = {}) {
  const registro = new Map();
  return function permitir(ip) {
    const ahora = Date.now();
    let entrada = registro.get(ip);
    if (!entrada || ahora >= entrada.reinicio) {
      entrada = { cuenta: 0, reinicio: ahora + ventanaMs };
      registro.set(ip, entrada);
    }
    entrada.cuenta += 1;
    // Limpieza periódica si crece demasiado
    if (registro.size > 1000) {
      for (const [k, v] of registro) {
        if (ahora >= v.reinicio) registro.delete(k);
      }
    }
    const restanteSeg = Math.max(1, Math.ceil((entrada.reinicio - ahora) / 1000));
    return { permitido: entrada.cuenta <= maxPeticiones, retryAfter: restanteSeg };
  };
}

module.exports = {
  COLECCIONES,
  validarEscritura,
  validarBorrado,
  crearRateLimiter,
};
