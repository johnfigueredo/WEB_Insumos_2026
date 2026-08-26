import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getFirestore, collection, getDocs, getDoc, setDoc, doc, updateDoc, writeBatch, serverTimestamp, arrayUnion, addDoc, deleteDoc, query, where } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";

window.obtenerEstadoExistencia = function(v) {
    const valor = Number(v);

    if (valor <= 4) return { texto: "Insumo agotado", badgeCromatico: "bg-red-900 text-white" };
    if (valor <= 9) return { texto: "Disponibilidad muy baja", badgeCromatico: "bg-red-500 text-white" };
    if (valor <= 19) return { texto: "Insumo próximo a agotarse", badgeCromatico: "bg-orange-600 text-white" };
    if (valor <= 39) return { texto: "Disponibilidad baja", badgeCromatico: "bg-orange-400 text-white" };
    if (valor <= 59) return { texto: "A mitad de insumo", badgeCromatico: "bg-yellow-500 text-white" };
    if (valor <= 89) return { texto: "Disponibilidad adecuada", badgeCromatico: "bg-emerald-500 text-white" };
    
    // Rango superior a 89
    return { texto: "Recien Reemplazado", badgeCromatico: "bg-[#38bdf8] text-white" };
};

window.obtenerEstadoAlerta = function(v) {
    return window.obtenerEstadoExistencia(v);
};

const normalizarValorFiltro = (valor) => {
    return String(valor ?? "")
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
};

const obtenerValorSelect = (id) => document.getElementById(id)?.value || "";

const obtenerTerminoBusquedaPrincipal = () => document.getElementById("input-busqueda-inteligente")?.value || "";

// ── Utilidad debounce ──
function debounce(fn, ms) {
    let timer;
    return (...args) => {
        clearTimeout(timer);
        timer = setTimeout(() => fn(...args), ms);
    };
}

// ── Caché de detección de ciclos (costosa: recorre historial) ──
// Se invalida cada vez que cargarDatos() actualiza window.misAreasHospital
const _cacheCiclos = new Map();
window._invalidarCacheCiclos = () => _cacheCiclos.clear();

function tieneCiclosRegistrados(item) {
    if (_cacheCiclos.has(item.id)) return _cacheCiclos.get(item.id);

    // Campos directos
    const directo =
        (Array.isArray(item.ciclos_consumo)   && item.ciclos_consumo.length   > 0) ||
        (Array.isArray(item.historico_ciclos)  && item.historico_ciclos.length  > 0) ||
        (Array.isArray(item.ciclos_pasados)    && item.ciclos_pasados.length    > 0) ||
        (typeof item.ciclos_pasados === "number" && item.ciclos_pasados > 0);

    let resultado = directo;

    if (!directo) {
        const hist = Array.isArray(item.historial_seguimientos)
            ? item.historial_seguimientos.map(s => Number(s.porcentaje_actual ?? s.porcentaje ?? 0)).filter(v => !isNaN(v))
            : [];
        for (let hi = 0; hi < hist.length - 1; hi++) {
            if (hist[hi] <= 15 && hist[hi + 1] >= 85) { resultado = true; break; }
        }
    }

    _cacheCiclos.set(item.id, resultado);
    return resultado;
}

const coincideFiltro = (valorItem, valorFiltro) => {
    return valorFiltro === "" || normalizarValorFiltro(valorItem) === normalizarValorFiltro(valorFiltro);
};

/** Compara la fecha del último seguimiento de un insumo (item.ultima_actualizacion,
 *  Timestamp de Firestore, Date o string) contra una fecha de filtro "YYYY-MM-DD".
 *  Sin filtro (fechaFiltro === "") siempre coincide. */
const coincideFechaUltimoSeguimiento = (item, fechaFiltro) => {
    if (!fechaFiltro) return true;
    let ts = item.ultima_actualizacion;
    if (ts && typeof ts === "object" && ts.seconds) {
        ts = new Date(ts.seconds * 1000);
    } else if (!(ts instanceof Date)) {
        ts = new Date(ts);
    }
    if (isNaN(ts?.getTime?.())) return false;
    const y = ts.getFullYear();
    const m = String(ts.getMonth() + 1).padStart(2, "0");
    const d = String(ts.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}` === fechaFiltro;
};

const coincideBusquedaPrincipal = (item, termino) => {
    const terminoNormalizado = normalizarValorFiltro(termino);
    if (!terminoNormalizado) return true;

    const textoBusqueda = [
        item.codigo_qr,
        item.nombre_area,
        item.gfh,
        item.piso,
        item.tipo_insumo,
        window.obtenerTipoInsumoAgrupado(item.tipo_insumo),
        item.ubicacion_dentro_area,
        item.estado_alerta,
        item.novedad_operativa
    ].map(normalizarValorFiltro).join(" ");

    return textoBusqueda.includes(terminoNormalizado);
};

window.obtenerTipoInsumoAgrupado = (valor) => {
    const texto = String(valor ?? "").trim();
    const normalizado = normalizarValorFiltro(texto);

    if (normalizado.includes("jabon") && normalizado.includes("manos")) return "Jabon de manos";
    if (normalizado.includes("papel") && normalizado.includes("higienico")) return "Papel higienico";
    if (normalizado.includes("toalla") && normalizado.includes("manos")) return "Toallas de manos";

    return texto || "Sin dato";
};

const novedadesDefinidas = [
    "Ninguna novedad",
    "Dispensador Averiado",
    "Area en Mantenimiento",
    "Area Cerrada",
    "Habitacion Aislada"
];

const estadosDefinidos = [
    "Insumo agotado",
    "Disponibilidad muy baja",
    "Insumo próximo a agotarse",
    "Disponibilidad baja",
    "A mitad de insumo",
    "Disponibilidad adecuada",
    "Recien Reemplazado"
];

const equivalenciasNovedades = {
    normal: "Ninguna novedad",
    "ninguna novedad": "Ninguna novedad",
    "dispensador averiado": "Dispensador Averiado",
    "area en mantenimiento": "Area en Mantenimiento",
    "area cerrada": "Area Cerrada",
    "habitacion aislada": "Habitacion Aislada"
};

const obtenerNovedadItem = (item) => {
    const novedad = normalizarValorFiltro(item.novedad_operativa || "Normal");
    return equivalenciasNovedades[novedad] || String(item.novedad_operativa || "Ninguna novedad").trim();
};

const esNovedadNormal = (novedad) => {
    const valor = normalizarValorFiltro(novedad);
    return valor === "normal" || valor === "ninguna novedad" || valor === "";
};

const obtenerEstadoItem = (item) => {
    return window.obtenerEstadoExistencia(item.porcentaje_actual).texto;
};

function ordenarValoresFiltro(a, b) {
    const numA = Number(a);
    const numB = Number(b);
    if (!Number.isNaN(numA) && !Number.isNaN(numB)) return numA - numB;
    return String(a).localeCompare(String(b), "es", { numeric: true, sensitivity: "base" });
}

function poblarSelectFiltro(id, valores, textoTodos, ordenar = true) {
    const select = document.getElementById(id);
    if (!select) return;

    const valorActual = select.value;
    const opciones = [...new Set(
        valores
            .map(valor => String(valor ?? "").trim())
            .filter(Boolean)
    )];

    if (ordenar) opciones.sort(ordenarValoresFiltro);

    select.innerHTML = `<option value="">${textoTodos}</option>`;
    opciones.forEach(valor => {
        const option = document.createElement("option");
        option.value = valor;
        option.textContent = valor;
        select.appendChild(option);
    });

    if (opciones.some(valor => normalizarValorFiltro(valor) === normalizarValorFiltro(valorActual))) {
        select.value = opciones.find(valor => normalizarValorFiltro(valor) === normalizarValorFiltro(valorActual));
    }
}

function poblarFiltros() {
    const datos = window.misAreasHospital || [];

    poblarSelectFiltro("filtro-piso", datos.map(item => item.piso), "Todos los pisos");
    poblarSelectFiltro("filtro-gfh", datos.map(item => item.gfh), "Todas las GFH");
    poblarSelectFiltro("filtro-insumo", datos.map(item => window.obtenerTipoInsumoAgrupado(item.tipo_insumo)), "Todos los Insumos");
    poblarSelectFiltro("filtro-estado", estadosDefinidos, "Todos los Estados", false);
    poblarSelectFiltro("filtro-novedad", novedadesDefinidas, "Todas las Novedades", false);
}

// ── Estado persistente de filtros por modo ──
// Cada modo (areas, insumos, rutas) guarda sus propios filtros y búsqueda
window._estadoFiltros = window._estadoFiltros || {
    areas:   { piso:"", gfh:"", insumo:"", estado:"", novedad:"", ciclos:"", fecha:"", busqueda:"", sugerencia: null, agrupar:"gfh", orden:"codigo_qr" },
    rutas:   { piso:"", gfh:"", insumo:"", estado:"", novedad:"", busqueda:"", sugerencia: null },
};

/** Guarda los valores actuales de los filtros en el estado del modo activo */
function guardarEstadoFiltrosActual() {
    const modo = window.vistaSeguimientoActual || "areas";
    const estado = window._estadoFiltros[modo];
    if (!estado) return;
    estado.piso      = obtenerValorSelect("filtro-piso");
    estado.gfh       = obtenerValorSelect("filtro-gfh");
    estado.insumo    = obtenerValorSelect("filtro-insumo");
    estado.estado    = obtenerValorSelect("filtro-estado");
    estado.novedad   = obtenerValorSelect("filtro-novedad");
    estado.ciclos    = obtenerValorSelect("filtro-ciclos") || "";
    estado.fecha     = obtenerValorSelect("filtro-fecha-area") || "";
    estado.agrupar   = obtenerValorSelect("filtro-agrupar") || "";
    estado.orden     = obtenerValorSelect("filtro-orden") || "pct_asc";
    estado.busqueda  = document.getElementById("input-busqueda-inteligente")?.value || "";
    estado.sugerencia = window._sugerenciaSeleccionada || null;
}

/** Restaura los filtros guardados del modo dado */
function restaurarEstadoFiltros(modo) {
    const estado = window._estadoFiltros[modo];
    if (!estado) return;

    const setSelect = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.value = val || "";
    };
    setSelect("filtro-piso",    estado.piso);
    setSelect("filtro-gfh",     estado.gfh);
    setSelect("filtro-insumo",  estado.insumo);
    setSelect("filtro-estado",  estado.estado);
    setSelect("filtro-novedad", estado.novedad);
    setSelect("filtro-ciclos",  estado.ciclos || "");
    setSelect("filtro-fecha-area", estado.fecha || "");
    const textoFechaArea = document.getElementById("filtro-fecha-area-texto");
    if (textoFechaArea) {
        if (estado.fecha) {
            const [y, m, d] = estado.fecha.split("-");
            textoFechaArea.textContent = `${d}/${m}/${y}`;
            textoFechaArea.classList.remove("text-slate-400");
            textoFechaArea.classList.add("text-slate-300", "font-bold");
        } else {
            textoFechaArea.textContent = "Todas las fechas";
            textoFechaArea.classList.add("text-slate-400");
            textoFechaArea.classList.remove("text-slate-300", "font-bold");
        }
    }
    setSelect("filtro-agrupar", estado.agrupar ?? "gfh");
    setSelect("filtro-orden",   estado.orden || "pct_asc");

    const inputBusq = document.getElementById("input-busqueda-inteligente");
    if (inputBusq) inputBusq.value = estado.busqueda || "";

    window._sugerenciaSeleccionada = estado.sugerencia || null;
}

window.filtrarYRenderizar = (resetPagina = true) => {
    // Siempre forzar visibilidad correcta antes de renderizar
    if (window._vistaActual !== "notificaciones") {
        aplicarVisibilidadFiltros(window.vistaSeguimientoActual || "areas");
    }
    if (resetPagina) window._paginacionCards.pagina = 1;

    const p  = obtenerValorSelect("filtro-piso");
    const g  = obtenerValorSelect("filtro-gfh");
    const i  = obtenerValorSelect("filtro-insumo");
    const e  = obtenerValorSelect("filtro-estado");
    const n  = obtenerValorSelect("filtro-novedad");
    const cc = obtenerValorSelect("filtro-ciclos");
    const fa = obtenerValorSelect("filtro-fecha-area");
    const busqueda = obtenerTerminoBusquedaPrincipal();
    const sel = window._sugerenciaSeleccionada;

    const modo = window.vistaSeguimientoActual || "areas";

    // Lista base: filtros de piso, GFH, novedad, ciclos y búsqueda aplican igual en todos los modos
    const listaBase = (window.misAreasHospital || []).filter(item => {
        if (sel) {
            if (sel.modo === "insumo" && item.id        !== sel.idOQr)    return false;
            if (sel.modo === "area"   && item.codigo_qr !== sel.codigoQr) return false;
        }
        if (cc === "con-ciclos" && !tieneCiclosRegistrados(item)) return false;
        return coincideFiltro(item.piso, p) &&
               coincideFiltro(item.gfh,  g) &&
               coincideFiltro(obtenerNovedadItem(item), n) &&
               (sel ? true : coincideBusquedaPrincipal(item, busqueda));
    });

    let listaParaRender;   // lo que va a las cards/tarjetas
    let listaParaAnalitica; // lo que va a KPIs y gráficas

    if (modo === "areas") {
        // En modo áreas: insumo, estado y fecha (último seguimiento) filtran a nivel de
        // insumo individual. La tarjeta del área aparece si al menos uno de sus insumos
        // coincide, pero dentro de la tarjeta solo se muestran los insumos que realmente
        // coinciden con esos filtros (no el área completa) — igual para los tres.
        const insumosMatcheados = listaBase.filter(item =>
            coincideFiltro(window.obtenerTipoInsumoAgrupado(item.tipo_insumo), i) &&
            coincideFiltro(obtenerEstadoItem(item), e) &&
            coincideFechaUltimoSeguimiento(item, fa)
        );

        listaParaRender    = insumosMatcheados;
        listaParaAnalitica = insumosMatcheados;

    } else {
        // En modo rutas: todos los filtros aplican fila a fila
        const listaFiltrada = listaBase.filter(item =>
            coincideFiltro(window.obtenerTipoInsumoAgrupado(item.tipo_insumo), i) &&
            coincideFiltro(obtenerEstadoItem(item), e)
        );
        listaParaRender    = listaFiltrada;
        listaParaAnalitica = listaFiltrada;
    }

    // Analítica de seguimiento: usa lista de insumos matcheados + modo activo
    if (typeof window.actualizarAnaliticaDesdeDatos === "function") {
        window.actualizarAnaliticaDesdeDatos(listaParaAnalitica, modo);
    }

    window.listaFiltradaSeguimiento = listaParaRender; // lista COMPLETA (sin paginar) — usada por acciones masivas, exportar, etc.

    if (window._vistaActual !== "notificaciones") {
        if (modo === "rutas") {
            window.renderizarVistaRutas();
            ocultarPaginacionCards();
        } else {
            // Único modo restante con paginación de tarjetas: Áreas.
            // Se pagina SIEMPRE (51 por página), incluso con agrupación (Piso/GFH) activa.
            // Un grupo puede quedar repartido entre dos páginas — es el comportamiento elegido.
            // ── Paginar SOLO lo que se renderiza visualmente; KPIs/gráficas ya usaron la lista completa arriba ──
            // Cada "elemento" a paginar es un ÁREA completa (no una fila de insumo), para no
            // cortar los insumos de una misma área entre dos páginas distintas.
            // IMPORTANTE: el orden de paginación debe calcularse con el MISMO criterio de
            // "Agrupar por" / "Ordenar por" que usa la vista (organizarZonasPorFiltro), y
            // NUNCA con el orden "crudo" en que llegan los datos. Si no, el agrupar/ordenar
            // solo queda aplicado dentro de cada página en vez de sobre el total filtrado.
            const zonasUnicas = {};
            listaParaRender.forEach(item => {
                const pctItem = Number(item.porcentaje_actual ?? 0);
                if (!zonasUnicas[item.codigo_qr]) {
                    zonasUnicas[item.codigo_qr] = {
                        codigo_qr: item.codigo_qr,
                        nombre_area: item.nombre_area,
                        piso: item.piso,
                        gfh: item.gfh,
                        _minPct: pctItem,
                    };
                } else if (pctItem < zonasUnicas[item.codigo_qr]._minPct) {
                    zonasUnicas[item.codigo_qr]._minPct = pctItem;
                }
            });
            const gruposOrdenAreas = organizarZonasPorFiltro(Object.values(zonasUnicas));
            const codigosEnOrden = [];
            gruposOrdenAreas.forEach(g => g.zonas.forEach(z => codigosEnOrden.push(z.codigo_qr)));

            const totalItems   = codigosEnOrden.length;
            let totalPaginas   = Math.max(1, Math.ceil(totalItems / TAMANO_PAGINA_CARDS));
            if (window._paginacionCards.pagina > totalPaginas) window._paginacionCards.pagina = totalPaginas;
            if (window._paginacionCards.pagina < 1) window._paginacionCards.pagina = 1;

            const inicio = (window._paginacionCards.pagina - 1) * TAMANO_PAGINA_CARDS;
            const codigosDePagina = new Set(codigosEnOrden.slice(inicio, inicio + TAMANO_PAGINA_CARDS));
            const listaPagina = listaParaRender.filter(item => codigosDePagina.has(item.codigo_qr));

            window.renderizarTarjetas(listaPagina);
            renderizarControlesPaginacion(totalItems, totalPaginas, window._paginacionCards.pagina, modo);
        }
    }
};

/** Cambia de página sin resetear los filtros activos */
/** Desplaza la página hasta que el elemento quede justo debajo del encabezado "sticky"
 *  (que scrollIntoView no tiene en cuenta, por eso terminaba dejando la parte de arriba tapada). */
window.desplazarseConOffsetHeader = function (elemento) {
    if (!elemento) return;
    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            const header = document.querySelector("header");
            const headerH = header ? header.offsetHeight : 0;
            const y = elemento.getBoundingClientRect().top + window.pageYOffset - headerH - 12;
            window.scrollTo({ top: Math.max(0, y), behavior: "smooth" });
        });
    });
};

window.cambiarPaginaCards = (nuevaPagina) => {
    window._paginacionCards.pagina = nuevaPagina;
    window.filtrarYRenderizar(false);
    // Llevar la vista justo encima del borde de la primera tarjeta de la página, sin que el encabezado la tape
    window.desplazarseConOffsetHeader(document.getElementById("contenedor-vista-cards"));
};

function ocultarPaginacionCards() {
    const cont = document.getElementById("contenedor-paginacion-cards");
    if (cont) { cont.className = "hidden"; cont.innerHTML = ""; }
    const contTop = document.getElementById("contenedor-paginacion-cards-top");
    if (contTop) { contTop.className = "hidden"; contTop.innerHTML = ""; }
}

/** Construye el HTML de "‹ Anterior · números · Siguiente ›" — reutilizable para Tarjetas y para Alertas */
/** Construye los controles de paginación (usado tanto en la barra superior pegajosa como
 *  en la paginación de abajo de las tarjetas): números de página COMPLETOS en escritorio
 *  (sm+, 640px) y solo Ant./Sig. en móvil, para que la barra se mantenga en una sola línea
 *  en pantallas angostas. soloAntSig=true fuerza solo Ant./Sig. en cualquier tamaño de
 *  pantalla, por si algún lugar puntual lo necesitara. */
window.construirHTMLPaginacion = function construirHTMLPaginacion(totalItems, totalPaginas, paginaActual, etiqueta, nombreFuncionCambio, dk, soloAntSig) {
    const btnClase = (deshabilitado) => `px-1.5 py-1 sm:px-2.5 sm:py-1.5 rounded-lg text-[8px] sm:text-[9px] lg:text-[11px] font-black uppercase tracking-wide whitespace-nowrap transition-colors cursor-pointer shrink-0 ${
        deshabilitado
            ? (dk ? "bg-slate-900/40 text-slate-600 cursor-not-allowed" : "bg-slate-100 text-slate-300 cursor-not-allowed")
            : (dk ? "bg-slate-800 hover:bg-slate-700 text-slate-200" : "bg-white hover:bg-slate-100 text-slate-700 border border-slate-200")
    }`;

    let numerosHTML = "";
    if (!soloAntSig) {
        // Mostrar como máximo 5 números de página alrededor de la página actual
        const radio = 2;
        let desde = Math.max(1, paginaActual - radio);
        let hasta = Math.min(totalPaginas, paginaActual + radio);
        if (hasta - desde < radio * 2) {
            if (desde === 1) hasta = Math.min(totalPaginas, desde + radio * 2);
            else if (hasta === totalPaginas) desde = Math.max(1, hasta - radio * 2);
        }
        for (let n = desde; n <= hasta; n++) {
            numerosHTML += `<button onclick="${nombreFuncionCambio}(${n})"
                class="w-7 h-7 lg:w-8 lg:h-8 shrink-0 rounded-lg text-[10px] lg:text-[11px] font-black transition-colors cursor-pointer ${
                    n === paginaActual
                        ? "bg-lime-400 text-white"
                        : (dk ? "bg-slate-800 hover:bg-slate-700 text-slate-300" : "bg-white hover:bg-slate-100 text-slate-600 border border-slate-200")
                }">${n}</button>`;
        }
    }

    return `
        <div class="flex items-center gap-1 lg:gap-1.5 shrink-0">
            <button onclick="${nombreFuncionCambio}(${paginaActual - 1})" ${paginaActual === 1 ? "disabled" : ""} class="${btnClase(paginaActual === 1)}">‹ Ant.</button>
            ${soloAntSig ? "" : `<div class="hidden sm:flex items-center gap-1">${numerosHTML}</div>`}
            <button onclick="${nombreFuncionCambio}(${paginaActual + 1})" ${paginaActual === totalPaginas ? "disabled" : ""} class="${btnClase(paginaActual === totalPaginas)}">Sig. ›</button>
        </div>`;
}

/** Dibuja "‹ Anterior · Página X de Y (Z resultados) · Siguiente ›" debajo de las tarjetas */
function renderizarControlesPaginacion(totalItems, totalPaginas, paginaActual, modo) {
    const cont = document.getElementById("contenedor-paginacion-cards");
    const contTop = document.getElementById("contenedor-paginacion-cards-top");
    if (!cont && !contTop) return;

    if (totalPaginas <= 1) { ocultarPaginacionCards(); return; }

    const dk = window._esOscuro !== false;
    const etiqueta = "área";
    const inicio = (paginaActual - 1) * TAMANO_PAGINA_CARDS + 1;
    const fin = Math.min(paginaActual * TAMANO_PAGINA_CARDS, totalItems);

    if (cont) {
        cont.className = "flex flex-wrap items-center justify-between gap-3 mt-5 pt-4 border-t " + (dk ? "border-slate-800/60" : "border-slate-200");
        cont.innerHTML = `
            <p class="text-[11px] font-bold ${dk ? "text-slate-500" : "text-slate-400"}">
                Mostrando ${inicio}–${fin} de ${totalItems} ${etiqueta}${totalItems !== 1 ? "s" : ""}
            </p>
            ${window.construirHTMLPaginacion(totalItems, totalPaginas, paginaActual, etiqueta, "window.cambiarPaginaCards", dk, false)}`;
    }

    // Barra superior pegajosa: mismo criterio que la de abajo — números completos en
    // escritorio (sm+, 640px) y solo Ant./Sig. en móvil, para que la barra quede en una
    // sola línea en pantallas angostas.
    if (contTop) {
        contTop.className = "flex items-center";
        contTop.innerHTML = window.construirHTMLPaginacion(totalItems, totalPaginas, paginaActual, etiqueta, "window.cambiarPaginaCards", dk, false);
    }
}

/** Reconstruye las opciones del selector "Ordenar" según la vista activa, preservando el
 *  valor previamente elegido si sigue siendo válido en el nuevo conjunto de opciones. */
function poblarOpcionesOrden(vista) {
    const select = document.getElementById("filtro-orden");
    if (!select || vista !== "areas") return;

    const valorPrevio = select.value;

    // "% Existencia" ordena las TARJETAS de área entre sí usando el insumo más crítico
    // (% más bajo) de cada área — los insumos DENTRO de cada tarjeta ya se ordenan solos
    // de menor a mayor, aparte de esto.
    select.innerHTML = `
        <option value="codigo_qr">A-Z</option>
        <option value="codigo_qr_desc">Z-A</option>
        <option value="pct_asc">% Existencia: bajo→alto</option>
        <option value="pct_desc">% Existencia: alto→bajo</option>
    `;

    const valoresValidos = [...select.options].map(o => o.value);
    select.value = valoresValidos.includes(valorPrevio) ? valorPrevio : "codigo_qr";
}

/** Aplica visibilidad correcta de filtros según la vista de seguimiento activa.
 *  Llamar siempre que cambie el subtab o se cargue la página. */
function aplicarVisibilidadFiltros(vista) {
    // filtro-tipo-alerta y filtro-fecha-alerta: SOLO en notificaciones
    document.getElementById("filtro-tipo-alerta")?.classList.add("hidden");
    document.getElementById("filtro-fecha-alerta-wrapper")?.classList.add("hidden");
    // El botón "Registro" (acciones-en-lote) es EXCLUSIVO de Alertas y Notificaciones —
    // reforzar su ocultamiento aquí también, ya que esta función corre en cada cambio de
    // subpestaña (Áreas/Insumos/Rutas) dentro de Seguimiento Insumos.
    document.getElementById("acciones-en-lote")?.classList.add("hidden");
    { const _al = document.getElementById("acciones-en-lote"); if (_al) _al.style.display = ""; }
    // filtro-ciclos y filtro-fecha-area: en Áreas (no en Rutas ni Notificaciones)
    const filtroCiclos = document.getElementById("filtro-ciclos");
    if (filtroCiclos) filtroCiclos.classList.toggle("hidden", vista !== "areas");
    document.getElementById("filtro-fecha-area-wrapper")?.classList.toggle("hidden", vista !== "areas");
    // filtro-agrupar y filtro-orden: en Áreas (no en Rutas ni en Notificaciones).
    const mostrarOrdenGrupo = vista === "areas";
    document.getElementById("filtro-agrupar")?.classList.toggle("hidden", !mostrarOrdenGrupo);
    document.getElementById("filtro-orden")?.classList.toggle("hidden", !mostrarOrdenGrupo);
    document.getElementById("barra-superior-cards")?.classList.toggle("hidden", !mostrarOrdenGrupo);
    poblarOpcionesOrden(vista);
    actualizarEstadoSwitchCompacto();
}

function actualizarControlesSeguimiento(vista) {
    // En modo notificaciones, index.html gestiona la visibilidad de filtros — no interferir
    if (window._vistaActual === "notificaciones") return;

    const labelBusqueda = document.getElementById("label-busqueda-inteligente");
    const bloqueBusqueda = labelBusqueda?.parentElement;
    const barraFiltros = document.getElementById("barra-filtros-segmentar");

    const ocultarControles = vista === "rutas";
    bloqueBusqueda?.classList.toggle("hidden", ocultarControles);
    barraFiltros?.classList.toggle("hidden", ocultarControles);

    if (!ocultarControles && labelBusqueda) {
        labelBusqueda.innerText = "BÚSQUEDA INTELIGENTE DE ZONAS (INVENTARIO):";
    }
}

// Cambia de vista guardando/restaurando filtros (uso interno de menu.js)
window.cambiarVistaSeguimiento = (vista) => {
    guardarEstadoFiltrosActual();
    window.vistaSeguimientoActual = vista;
    actualizarControlesSeguimiento(vista);
    restaurarEstadoFiltros(vista);
    aplicarVisibilidadFiltros(vista);
    const btnAccion = document.getElementById("btn-accion-principal-dinamico");
    if (btnAccion) btnAccion.classList.toggle("hidden", vista !== "areas");
    window.filtrarYRenderizar();
};

// Versión silenciosa: solo renderiza con los filtros YA en el DOM (llamada desde index.html tras restaurar)
window.cambiarVistaSeguimientoSilencioso = (vista) => {
    window.vistaSeguimientoActual = vista;
    actualizarControlesSeguimiento(vista);
    aplicarVisibilidadFiltros(vista);
    const btnAccion = document.getElementById("btn-accion-principal-dinamico");
    if (btnAccion) btnAccion.classList.toggle("hidden", vista !== "areas");
    window.filtrarYRenderizar();
};

const firebaseConfig = {
    apiKey: "AIzaSyBrSfKSSu8L8mt7QzLvlwxGGwtn4QK3Jyo",
    authDomain: "insumos-app-4cf2a.firebaseapp.com",
    projectId: "insumos-app-4cf2a",
    storageBucket: "insumos-app-4cf2a.firebasestorage.app",
    messagingSenderId: "1067779598662",
    appId: "1:1067779598662:web:fd1779fc5c164f9b8edd47"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);

// ════════════════════════════════════════════════════════════════════════
// 🔐 AUTENTICACIÓN Y ROLES
// La app tiene 2 cuentas compartidas creadas manualmente en Firebase Console
// (Authentication → Users): una "admin" (permisos completos) y una
// "operador" (no puede crear áreas nuevas ni eliminar insumos). El rol de
// cada cuenta vive en Firestore, colección "usuarios_roles", documento con
// ID = UID del usuario, campo "rol" = "admin" | "operador". Esa colección
// no es editable desde el cliente (ver reglas de seguridad de Firestore).
//
// Las reglas de Firestore son la ÚNICA protección real (lo que se hace acá
// en el cliente es solo para ocultar botones y dar una mejor experiencia;
// alguien podría saltarse el JS, pero nunca las reglas del servidor).
// ════════════════════════════════════════════════════════════════════════
window.rolUsuarioActual = null; // "admin" | "operador" | null (aún no resuelto / sin sesión)

async function resolverRolUsuario(uid) {
    try {
        const snap = await getDoc(doc(db, "usuarios_roles", uid));
        return snap.exists() ? (snap.data().rol || "operador") : "operador";
    } catch (err) {
        console.error("❌ Error obteniendo el rol del usuario:", err);
        return "operador"; // ante cualquier duda, el rol más restrictivo
    }
}

/** Controla los 2 estados de #pantalla-login:
 *  mostrarPantallaLogin("verificando") → overlay visible, solo el spinner (mientras
 *    Firebase confirma si ya había sesión guardada en este navegador).
 *  mostrarPantallaLogin("formulario")  → overlay visible, formulario de usuario/clave
 *    (Firebase confirmó que NO hay sesión activa).
 *  mostrarPantallaLogin(false)         → overlay oculto por completo (sí hay sesión). */
function mostrarPantallaLogin(estado) {
    const overlay = document.getElementById("pantalla-login");
    const spinner = document.getElementById("login-verificando");
    const formulario = document.getElementById("login-formulario-wrap");
    overlay?.classList.toggle("hidden", estado === false);
    spinner?.classList.toggle("hidden", estado !== "verificando");
    formulario?.classList.toggle("hidden", estado !== "formulario");
    const btnSalir = document.getElementById("btn-cerrar-sesion");
    if (btnSalir) btnSalir.classList.toggle("hidden", estado !== false);
}

/** Oculta/inhabilita en la UI las acciones exclusivas de admin (crear área,
 *  añadir insumo a área existente, eliminar insumo) cuando el rol activo es
 *  "operador". Es una capa de conveniencia — la protección real está en las
 *  reglas de Firestore, que rechazarían la operación aunque el botón se
 *  mostrara igual. */
function aplicarRestriccionesDeRolEnUI() {
    const esAdmin = window.rolUsuarioActual === "admin";
    document.getElementById("btn-accion-principal-dinamico")?.classList.toggle("hidden", !esAdmin);
    document.body.classList.toggle("rol-operador", !esAdmin);

    // Operador: solo puede ver "Seguimiento por Áreas" — se oculta la barra de subtabs
    // (Áreas/Rutas) y se fuerza el modo a "areas". El primer render de la barra ocurre
    // al cargar la página, ANTES de que el rol esté resuelto (la pantalla de login la
    // tapa mientras tanto), así que acá se corrige apenas se conoce el rol — solo si lo
    // que está montado ahora mismo en el contenedor es la barra de Seguimiento (y no,
    // por ejemplo, la de Notificaciones, que comparte el mismo contenedor).
    const esOperador = window.rolUsuarioActual === "operador";
    if (esOperador) window._estadoSubTab = "areas";
    const muelle = document.getElementById("muelle-selector-contenedor");
    if (muelle && muelle.querySelector("#subtab-areas")) {
        muelle.classList.toggle("hidden", esOperador);
    }
}

// Firebase Authentication (proveedor correo/contraseña) exige que el identificador
// tenga formato de correo — no acepta un usuario simple como "admin". Para que el
// personal pueda escribir solo "admin" u "operador" (sin tener que recordar ningún
// dominio), si lo que escriben no trae "@" le agregamos este dominio interno fijo
// por detrás. Los usuarios reales que hay que crear en Firebase Console son entonces
// admin@sani.local y operador@sani.local (ver instrucciones de configuración).
const DOMINIO_LOGIN_INTERNO = "sani.local";
function normalizarUsuarioComoCorreo(valor) {
    const v = (valor || "").trim();
    return v.includes("@") ? v : `${v}@${DOMINIO_LOGIN_INTERNO}`;
}

const formLogin = document.getElementById("form-login");
if (formLogin) {
    formLogin.addEventListener("submit", async (e) => {
        e.preventDefault();
        const correo = normalizarUsuarioComoCorreo(document.getElementById("login-correo")?.value);
        const clave = document.getElementById("login-clave")?.value;
        const elError = document.getElementById("login-error");
        const btnEntrar = document.getElementById("login-btn-entrar");
        if (elError) elError.classList.add("hidden");
        if (btnEntrar) { btnEntrar.disabled = true; btnEntrar.textContent = "Entrando…"; }
        try {
            await signInWithEmailAndPassword(auth, correo, clave);
            // onAuthStateChanged se encarga de ocultar la pantalla y cargar los datos
        } catch (err) {
            console.error("❌ Error de inicio de sesión:", err);
            if (elError) {
                elError.textContent = "Usuario o contraseña incorrectos.";
                elError.classList.remove("hidden");
            }
        } finally {
            if (btnEntrar) { btnEntrar.disabled = false; btnEntrar.textContent = "Entrar"; }
        }
    });
}

document.getElementById("btn-cerrar-sesion")?.addEventListener("click", () => {
    signOut(auth).catch(err => console.error("❌ Error cerrando sesión:", err));
});

// ── Panel de KPIs/gráficas colapsable (oculto por defecto en todos los tamaños de pantalla) ──
document.getElementById("btn-toggle-panel-analitico")?.addEventListener("click", () => {
    const panel = document.getElementById("panel-analitico-colapsable");
    const btn = document.getElementById("btn-toggle-panel-analitico");
    const label = document.getElementById("btn-toggle-panel-analitico-label");
    if (!panel) return;
    const seVaAAbrir = panel.classList.contains("panel-analitico-cerrado");
    panel.classList.toggle("panel-analitico-cerrado", !seVaAAbrir);
    btn?.classList.toggle("abierto", seVaAAbrir);
    if (label) label.textContent = seVaAAbrir ? "Ocultar resumen y gráficas" : "Ver resumen y gráficas";
});

// ════════════════════════════════════════════════════════════════
// 🚦 ARRANQUE INICIAL COORDINADO (DOM listo + sesión confirmada)
// Antes, onAuthStateChanged llamaba SIEMPRE a cargarDatos() (carga completa,
// 1500 lecturas) sin importar si ya había una caché local vigente — eso
// pisaba por completo la lógica de caché/incremental de más abajo, y
// significaba una carga completa EN CADA apertura de la app, no solo cuando
// hacía falta. Ahora ambos disparadores (DOM listo y sesión confirmada)
// avisan a la misma función, que solo actúa una vez que las dos cosas ya
// pasaron — y usa la caché cuando está vigente, igual que el resto del
// sistema de sincronización económica.
// ════════════════════════════════════════════════════════════════
let _domListoParaArranque = false;
let _sesionListaParaArranque = false;
let _arranqueInicialHecho = false;

async function _intentarArranqueInicial() {
    if (!_domListoParaArranque || !_sesionListaParaArranque) return;
    if (_arranqueInicialHecho) return;
    _arranqueInicialHecho = true;

    const cache = _cargarCacheLocal();
    if (cache) {
        window.misAreasHospital = cache.datos;
        window._marcaUltimaSincronizacion = cache.marca;
        try {
            if (typeof cargarRutaPersonalizada === "function") await cargarRutaPersonalizada();
        } catch (err) {
            console.error("❌ Error cargando ruta personalizada:", err);
        }
        refrescarUIConDatosActuales();
        sincronizarIncremental(); // trae solo lo cambiado desde que se guardó la caché
    } else {
        await cargarDatos();
    }
}

onAuthStateChanged(auth, async (user) => {
    if (user) {
        window.rolUsuarioActual = await resolverRolUsuario(user.uid);
        aplicarRestriccionesDeRolEnUI();
        mostrarPantallaLogin(false);
        // Recién ahora hay sesión válida (cualquier lectura anterior, sin
        // sesión, habría sido rechazada por las reglas de Firestore).
        _sesionListaParaArranque = true;
        await _intentarArranqueInicial();
    } else {
        window.rolUsuarioActual = null;
        // Se resetea para que un cierre + nuevo inicio de sesión en la misma
        // pestaña (sin recargar la página) vuelva a disparar el arranque.
        _sesionListaParaArranque = false;
        _arranqueInicialHecho = false;
        mostrarPantallaLogin("formulario");
    }
});

window.misAreasHospital = [];
window.vistaSeguimientoActual = "areas";
window.graficosInsumosActivos = {};
window.rutaPersonalizadaIds = [];

// ── Paginación de tarjetas (evita renderizar cientos/miles de nodos de golpe,
//    lo que sobrecarga el GPU de celulares de gama media/baja) ──
window._paginacionCards = { pagina: 1 };
const TAMANO_PAGINA_CARDS = 51;

// ── Modo compacto/descompactado de tarjetas de Áreas (único modo que las usa) ──
window._modoCompactoAreas = false;   // por defecto DESCOMPACTADA (tarjeta completa, como hoy)

/** Sincroniza el switch visual con el estado de la vista activa. */
function actualizarEstadoSwitchCompacto() {
    const chk = document.getElementById("switch-modo-compacto");
    const lbl = document.getElementById("switch-compacto-label");
    if (!chk) return;
    const compacto = window._modoCompactoAreas;
    chk.checked = compacto;
    if (lbl) lbl.textContent = compacto ? "Compactas" : "Completas";
}
window.actualizarEstadoSwitchCompacto = actualizarEstadoSwitchCompacto;

/** Alterna compacto/completo para la vista de Áreas. */
window.toggleModoCompacto = () => {
    window._modoCompactoAreas = !window._modoCompactoAreas;
    actualizarEstadoSwitchCompacto();
    window.filtrarYRenderizar(false);
};

function normalizarTexto(t) { 
    return String(t).trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""); 
}

// ── Parseo robusto de fechas de seguimiento ──
// Antes confiábamos ciegamente en fecha_iso/fecha_registro/timestamp. Pero se detectó que
// algunos registros (probablemente migrados/importados) tienen ese timestamp mal calculado
// —a veces con la fecha de importación en vez de la fecha real del seguimiento— mientras que
// el texto que el usuario SÍ ve en pantalla ("fecha": dd/mm/aaaa y "hora": HH:mm) es correcto.
// Esto producía ciclos de duración casi nula (p. ej. "0.1 días") porque el inicio y el fin del
// ciclo terminaban con timestamps casi idénticos aunque las fechas mostradas distaran días.
//
// Ahora reconstruimos primero la fecha desde el texto visible (fecha+hora) y solo usamos el
// timestamp preciso (con segundos) si coincide razonablemente (±5 min) con ese texto — así
// mantenemos precisión al segundo cuando el dato es confiable, pero no dejamos que un
// timestamp corrupto descuadre el orden real ni la duración de los ciclos.
function parsearFechaSeguimiento(valor, fechaTexto, horaTexto) {
    let fechaManual = null;
    if (fechaTexto) {
        const partes = String(fechaTexto).trim().split("/").map(Number);
        if (partes.length === 3 && partes.every(n => Number.isFinite(n))) {
            const [dia, mes, anioCrudo] = partes;
            const anio = anioCrudo < 100 ? 2000 + anioCrudo : anioCrudo;
            let horas = 0, minutos = 0;
            if (horaTexto) {
                const [h, m] = String(horaTexto).trim().split(":").map(Number);
                if (Number.isFinite(h)) horas = h;
                if (Number.isFinite(m)) minutos = m;
            }
            const candidato = new Date(anio, mes - 1, dia, horas, minutos);
            if (!Number.isNaN(candidato.getTime())) fechaManual = candidato;
        }
    }

    if (valor) {
        const fechaValor = valor.seconds ? new Date(valor.seconds * 1000) : new Date(valor);
        if (!Number.isNaN(fechaValor.getTime())) {
            const TOLERANCIA_MS = 5 * 60000; // 5 minutos, cubre el redondeo a HH:mm del texto
            if (!fechaManual || Math.abs(fechaValor - fechaManual) <= TOLERANCIA_MS) {
                return fechaValor; // coincide (o no hay con qué comparar): usar el timestamp preciso
            }
            return fechaManual; // discrepan: el texto visible es la fuente confiable
        }
    }

    if (fechaManual) return fechaManual;
    return new Date();
}
// Se expone globalmente para que otros scripts (p. ej. el inline de index.html) reutilicen
// exactamente la misma lógica de parseo, en vez de duplicarla con el mismo riesgo de bug.
window.parsearFechaSeguimiento = parsearFechaSeguimiento;

/** Genera un identificador único y estable para un seguimiento del historial, usado para
 *  poder borrarlo puntualmente más adelante sin depender de su posición en el arreglo.
 *  Se prioriza fecha_iso (marca con milisegundos, casi siempre única); si no existe, se
 *  arma una clave de respaldo combinando fecha+hora+porcentaje. */
function claveSeguimiento(seg) {
    return seg.fecha_iso || seg.fecha_registro || seg.timestamp || `${seg.fecha || ""}_${seg.hora || ""}_${seg.porcentaje_actual ?? seg.porcentaje ?? ""}`;
}
window.claveSeguimiento = claveSeguimiento;

function obtenerHistorialSeguimiento(insumo) {
    const historial = Array.isArray(insumo.historial_seguimientos)
        ? insumo.historial_seguimientos
        : (Array.isArray(insumo.seguimientos) ? insumo.seguimientos : []);

    const puntos = historial.map(seg => {
        const fechaBase = seg.fecha_iso || seg.fecha_registro || seg.timestamp;
        const fecha = parsearFechaSeguimiento(fechaBase, seg.fecha, seg.hora);
        return {
            fecha,
            etiqueta: seg.fecha && seg.hora ? `${String(seg.fecha).slice(0, 5)} ${seg.hora}` : fecha.toLocaleDateString("es-CO", { day: "2-digit", month: "2-digit" }),
            porcentaje: Number(seg.porcentaje_actual ?? seg.porcentaje ?? insumo.porcentaje_actual ?? 0),
            // Marca los puntos registrados manualmente como "Fecha Último Reemplazo" (pestaña
            // Registrar Ciclo) — estos SIEMPRE cuentan como inicio real de un ciclo nuevo,
            // sin importar el punto anterior.
            esReemplazo: seg.origen === "reemplazo_manual",
            // Clave que identifica el seguimiento real en la base de datos (permite borrarlo
            // puntualmente desde la gráfica).
            clave: claveSeguimiento(seg)
        };
    }).filter(p => !Number.isNaN(p.porcentaje));

    if (puntos.length === 0) {
        const fecha = parsearFechaSeguimiento(insumo.ultima_actualizacion);
        puntos.push({
            fecha,
            etiqueta: "Actual",
            porcentaje: Number(insumo.porcentaje_actual ?? 0),
            clave: null // punto sintético (no hay seguimiento real que borrar)
        });
    }

    return puntos.sort((a, b) => a.fecha - b.fecha);
}

function obtenerCiclosInsumo(insumo, historial) {
    const UMBRAL_BAJO = 10; // Umbral "bajo" para considerar cerrado un ciclo (insumo prácticamente agotado)

    // ── 1. Ciclos automáticos: medidos entre reemplazos CONSECUTIVOS reales ──
    // Un "inicio de ciclo" es cualquier punto del historial que sea:
    //   a) una "Fecha Último Reemplazo" registrada manualmente (100%, siempre cuenta), o
    //   b) un salto natural detectado en el propio historial: de ≤15% a ≥85%.
    // Para cada inicio, se busca el primer punto POSTERIOR (antes del siguiente inicio)
    // que caiga al umbral bajo — esos días son la duración real de ESE ciclo.
    const ciclosAutomaticos = [];
    if (Array.isArray(historial) && historial.length >= 2) {
        const iniciosCiclo = [];
        for (let i = 0; i < historial.length; i++) {
            const p = historial[i];
            const anterior = historial[i - 1];
            const esSaltoAlto = !!anterior && anterior.porcentaje <= 15 && p.porcentaje >= 85;
            // El PRIMER punto del historial también cuenta como inicio de ciclo: no tiene
            // un punto anterior con el cual detectar un "salto", pero eso no significa que
            // no haya arrancado un ciclo real ahí — si no lo contamos, la primera bajada
            // de existencia (antes del primer salto detectado) queda huérfana y su cierre
            // (agotamiento) nunca se atribuye a ningún ciclo, aunque ya se haya completado.
            const esPrimerPunto = i === 0;
            if (p.esReemplazo || esSaltoAlto || esPrimerPunto) iniciosCiclo.push(i);
        }

        for (let k = 0; k < iniciosCiclo.length; k++) {
            const idxInicio = iniciosCiclo[k];
            const idxLimite = (k + 1 < iniciosCiclo.length) ? iniciosCiclo[k + 1] : historial.length;
            let fechaFinCiclo = null;
            for (let j = idxInicio + 1; j < idxLimite; j++) {
                if (historial[j].porcentaje <= UMBRAL_BAJO) { fechaFinCiclo = historial[j].fecha; break; }
            }
            if (fechaFinCiclo) {
                const dias = Math.round(Math.max(0, (fechaFinCiclo - historial[idxInicio].fecha) / 86400000) * 10) / 10;
                if (dias > 0) ciclosAutomaticos.push(dias);
            }
        }
    }

    // ── 2. Ciclos registrados manualmente en días (pestaña Registrar Ciclo) ──
    let ciclosManuales = [];
    if (Array.isArray(insumo.ciclos_consumo) && insumo.ciclos_consumo.length > 0) {
        ciclosManuales = insumo.ciclos_consumo.map(c => Number(c.dias)).filter(v => !Number.isNaN(v) && v > 0);
    } else if (Array.isArray(insumo.historico_ciclos)) {
        ciclosManuales = insumo.historico_ciclos.map(Number).filter(v => !Number.isNaN(v));
    } else if (Array.isArray(insumo.ciclos_pasados)) {
        ciclosManuales = insumo.ciclos_pasados.map(Number).filter(v => !Number.isNaN(v));
    } else if (typeof insumo.ciclos_pasados === "number") {
        ciclosManuales = [Number(insumo.ciclos_pasados)];
    }

    // ── 3. Combinar ambas fuentes en un solo promedio ──
    const ciclos = [...ciclosAutomaticos, ...ciclosManuales];

    const promedio = ciclos.length
        ? Math.round((ciclos.reduce((sum, valor) => sum + valor, 0) / ciclos.length) * 10) / 10
        : Number(insumo.promedio_duracion_dias || insumo.promedio_duracion || 0);

    return { ciclos, promedio: Number.isNaN(promedio) ? 0 : promedio };
}

function obtenerNovedadVisual(insumo) {
    const novedad = obtenerNovedadItem(insumo);
    return novedad === "Ninguna novedad" ? "Normal" : novedad;
}

function obtenerEstadoCompacto(textoEstado) {
    const estado = normalizarTexto(textoEstado);
    if (estado.includes("proximo")) return "Prox. agotarse";
    if (estado.includes("muy baja")) return "Muy baja";
    if (estado.includes("agotado")) return "Agotado";
    if (estado.includes("baja")) return "Baja";
    if (estado.includes("mitad")) return "Mitad";
    if (estado.includes("adecuada")) return "Adecuada";
    if (estado.includes("reemplazado")) return "Reemplazado";
    return textoEstado;
}

function obtenerClaseNovedadRuta(novedad) {
    const valor = normalizarTexto(novedad);
    if (valor.includes("averiado")) return "bg-red-50 text-red-700 border-red-100";
    if (valor.includes("mantenimiento")) return "bg-amber-50 text-amber-700 border-amber-100";
    if (valor.includes("cerrada")) return "bg-slate-100 text-slate-700 border-slate-200";
    if (valor.includes("aislada")) return "bg-purple-50 text-purple-700 border-purple-100";
    return "bg-emerald-50 text-emerald-700 border-emerald-100";
}

/**
 * Ordena (alfabéticamente por Nombre de Área o por Código de Área — control "Ordenar") y
 * opcionalmente agrupa (control "Agrupar por") las tarjetas de Área. Los insumos DENTRO de
 * cada tarjeta se ordenan aparte, siempre por % ascendente y de forma automática (ver
 * renderizarTarjetas), sin depender de este control.
 * Devuelve siempre un arreglo de grupos: [{ etiqueta: null|"Piso: 3", zonas: [...] }, ...]
 * Si no hay agrupación activa, devuelve un único grupo con etiqueta null.
 */
function organizarZonasPorFiltro(zonasArray) {
    const orden = document.getElementById("filtro-orden")?.value || "codigo_qr";
    const agrupar = document.getElementById("filtro-agrupar")?.value || "";

    // % representativo del área = el insumo MÁS CRÍTICO (% más bajo) de todos los suyos.
    // Si la zona trae su propio arreglo "insumos" (como en renderizarTarjetas) se calcula
    // desde ahí; si no (como en el cálculo de orden de paginación) se usa "_minPct",
    // que ya viene precalculado por quien construyó el objeto.
    const obtenerPctCritico = (zona) => {
        if (Array.isArray(zona.insumos) && zona.insumos.length) {
            return Math.min(...zona.insumos.map(ins => Number(ins.porcentaje_actual ?? 0)));
        }
        return Number(zona._minPct ?? 0);
    };

    const comparadores = {
        codigo_qr:      (a, b) => String(a.codigo_qr || "").localeCompare(String(b.codigo_qr || ""), "es", { numeric: true, sensitivity: "base" }),
        codigo_qr_desc: (a, b) => String(b.codigo_qr || "").localeCompare(String(a.codigo_qr || ""), "es", { numeric: true, sensitivity: "base" }),
        pct_asc:        (a, b) => obtenerPctCritico(a) - obtenerPctCritico(b),
        pct_desc:       (a, b) => obtenerPctCritico(b) - obtenerPctCritico(a),
    };
    const conPct = [...zonasArray].sort(comparadores[orden] || comparadores.codigo_qr);

    if (!agrupar) return [{ etiqueta: null, zonas: conPct }];

    // Se agrupa por una clave NORMALIZADA (sin mayúsculas, tildes ni espacios extra) para
    // que "Almacenes y Depósitos" y "ALMACENES Y DEPÓSITOS" caigan en el mismo grupo, aunque
    // estén escritos distinto en la base de datos. La etiqueta que se muestra usa el texto
    // original (con su formato tal cual), tomado de la primera zona encontrada de ese grupo.
    const grupos = {};
    conPct.forEach(z => {
        const valorCrudo = agrupar === "piso" ? (z.piso || "Sin piso asignado") : (z.gfh || "Sin GFH asignada");
        const clave = normalizarTexto(valorCrudo);
        if (!grupos[clave]) grupos[clave] = { etiquetaOriginal: String(valorCrudo).trim(), zonas: [] };
        grupos[clave].zonas.push(z);
    });

    const etiquetaPrefijo = agrupar === "piso" ? "Piso" : "GFH";
    return Object.values(grupos)
        .sort((a, b) => a.etiquetaOriginal.localeCompare(b.etiquetaOriginal, "es", { numeric: true, sensitivity: "base" }))
        .map(g => ({ etiqueta: `${etiquetaPrefijo}: ${g.etiquetaOriginal}`, zonas: g.zonas }));
}
window.organizarZonasPorFiltro = organizarZonasPorFiltro;

window.renderizarTarjetas = (listaAreas) => {
    // 1. Validar existencia del contenedor
    const cardsContainer = document.getElementById("contenedor-vista-cards");
    if (!cardsContainer) {
        console.error("❌ El contenedor 'contenedor-vista-cards' no existe.");
        return;
    }
    cardsContainer.className = "grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 lg:gap-5 block";

    // 2. Control de estado vacío
    if (listaAreas.length === 0) {
        const dkVacio = window._esOscuro !== false;
        const claseVacio = dkVacio
            ? "bg-[#141b2b] border-slate-700 text-slate-500"
            : "bg-white border-gray-200 text-gray-400";
        cardsContainer.innerHTML = `
            <div class="col-span-full text-center py-12 ${claseVacio} rounded-2xl border text-xs font-medium">
                ❌ No se encontraron infraestructuras con los filtros seleccionados.
            </div>`;
        return;
    }

    // 3. Agrupación de datos
    const mapeoZonas = {};
    listaAreas.forEach(item => {
        if (!mapeoZonas[item.codigo_qr]) {
            mapeoZonas[item.codigo_qr] = {
                codigo_qr: item.codigo_qr,
                nombre_area: item.nombre_area,
                piso: item.piso,
                gfh: item.gfh,
                insumos: []
            };
        }
        mapeoZonas[item.codigo_qr].insumos.push(item);
    });

    const ahoraRender = new Date();

    // 4. Funciones utilitarias (Tiempo y Agotamiento)
    const calcularTiempoRelativo = (timestampFirebase, ahora) => {
        if (!timestampFirebase) return "Sin auditar";
        let fechaRegistro = (timestampFirebase.seconds) ? new Date(timestampFirebase.seconds * 1000) : new Date(timestampFirebase);
        if (isNaN(fechaRegistro.getTime())) return "Sin auditar";
        const diffMs = ahora - fechaRegistro;
        const diffMin = Math.floor(diffMs / 60000);
        if (diffMin < 1) return "Hace unos instantes";
        if (diffMin < 60) return `Hace ${diffMin} min`;
        const diffH = Math.floor(diffMin / 60);
        if (diffH < 24) return `Hace ${diffH} h`;
        const dias = Math.floor(diffH / 24);
        return `Hace ${dias} día${dias > 1 ? 's' : ''}`;
    };

    const calcularAgotamientoAvanzado = (insumo) => {
        const nov = String(insumo.novedad_operativa || insumo.estado_alerta || "").toLowerCase();
        if (nov.includes("aislada")) return "⚠️ BLOQUEADO POR AISLAMIENTO";
        if (nov.includes("cerrada")) return "⚠️ ÁREA CERRADA";
        if (nov.includes("averiado")) return "⚠️ DISPENSADOR AVERIADO";

        const pct = Number(insumo.porcentaje_actual);
        if (pct <= 4) return "🚨 Agotamiento inminente: < 4 horas";

        // Mismo cálculo que usa el botón "Detalles" (obtenerCiclosInsumo), para que el
        // "Agotamiento prom" de la tarjeta SIEMPRE coincida con "Promedio ciclo" del modal —
        // antes esto era una fórmula fija por rango de % que no reflejaba el historial real.
        const { promedio } = obtenerCiclosInsumo(insumo, obtenerHistorialSeguimiento(insumo));
        if (!promedio) return "Agotamiento prom: sin datos suficientes";
        return `Agotamiento prom: ${promedio} día${promedio === 1 ? '' : 's'}`;
    };

    // 5. Ciclo de renderizado (se acumula el HTML y se inserta una sola vez al final,
    //    en vez de un insertAdjacentHTML por tarjeta — evita N reflows consecutivos)
    const htmlTarjetas = [];
    const gruposOrganizadosAreas = organizarZonasPorFiltro(Object.values(mapeoZonas));
    gruposOrganizadosAreas.forEach(grupo => {
        if (grupo.etiqueta) {
            const claseHeaderGrupo = window._esOscuro !== false ? "text-slate-400 border-slate-700" : "text-slate-500 border-slate-200";
            htmlTarjetas.push(`<div class="col-span-full flex items-center gap-2 text-[11px] font-black uppercase tracking-widest border-b pb-1 mt-3 ${claseHeaderGrupo}">${grupo.etiqueta} <span class="opacity-60 font-bold normal-case">(${grupo.zonas.length} área${grupo.zonas.length !== 1 ? "s" : ""})</span></div>`);
        }
        grupo.zonas.forEach(zona => {
        // Detectar novedad para el Badge (priorizamos si algún insumo tiene novedad)
        const insumoConNovedad = zona.insumos.find(i => i.novedad_operativa && i.novedad_operativa.toLowerCase() !== "normal");
        const novedadTexto = insumoConNovedad ? insumoConNovedad.novedad_operativa : "Sin novedad";

        // Modo oscuro — debe declararse PRIMERO para que lo usen las funciones siguientes
        const dk = window._esOscuro !== false;

        // Estilos para el badge
        const getEstiloNovedad = (n) => {
            const low = String(n).toLowerCase();
            if (dk) {
                if (low.includes("aislada"))      return "bg-purple-950 text-purple-300 border-purple-800";
                if (low.includes("mantenimiento")) return "bg-amber-950 text-amber-300 border-amber-800";
                if (low.includes("cerrada"))       return "bg-slate-700 text-slate-300 border-slate-600";
                if (low.includes("averiado"))      return "bg-red-950 text-red-300 border-red-800";
                return "bg-emerald-950 text-emerald-300 border-emerald-800";
            } else {
                if (low.includes("aislada"))      return "bg-purple-100 text-purple-700 border-purple-200";
                if (low.includes("mantenimiento")) return "bg-amber-100 text-amber-700 border-amber-200";
                if (low.includes("cerrada"))       return "bg-slate-200 text-slate-700 border-slate-300";
                if (low.includes("averiado"))      return "bg-red-100 text-red-700 border-red-200";
                return "bg-emerald-50 text-emerald-600 border-emerald-200";
            }
        };

        // Detectar si el área está completamente bloqueada
        const novedadLow = String(novedadTexto).toLowerCase();
        const esBloqueada = novedadLow.includes("aislada") || novedadLow.includes("cerrada") || novedadLow.includes("mantenimiento");
        const getBloqueoBadge = () => {
            if (dk) {
                if (novedadLow.includes("aislada"))      return { icono: "☣️", texto: "BLOQUEADO — ÁREA AISLADA",         clase: "bg-purple-950 border border-purple-800 text-purple-300" };
                if (novedadLow.includes("mantenimiento")) return { icono: "🚧", texto: "BLOQUEADO — EN MANTENIMIENTO",     clase: "bg-amber-950 border border-amber-800 text-amber-300" };
                if (novedadLow.includes("cerrada"))       return { icono: "🔒", texto: "BLOQUEADO — INSTALACIÓN CERRADA", clase: "bg-slate-800 border border-slate-600 text-slate-300" };
            } else {
                if (novedadLow.includes("aislada"))      return { icono: "☣️", texto: "BLOQUEADO — ÁREA AISLADA",         clase: "bg-purple-50 border border-purple-200 text-purple-700" };
                if (novedadLow.includes("mantenimiento")) return { icono: "🚧", texto: "BLOQUEADO — EN MANTENIMIENTO",     clase: "bg-amber-50 border border-amber-200 text-amber-700" };
                if (novedadLow.includes("cerrada"))       return { icono: "🔒", texto: "BLOQUEADO — INSTALACIÓN CERRADA", clase: "bg-slate-100 border border-slate-300 text-slate-600" };
            }
            return null;
        };
        const bloqueo = getBloqueoBadge();

        const T = {
            card:        dk ? "bg-[#141b2b] border-slate-700 hover:border-lime-500 shadow-[0_2px_10px_rgba(0,0,0,0.2)] hover:shadow-[0_4px_16px_rgba(0,0,0,0.3)]"
                            : "bg-white border-slate-200 hover:border-lime-400/60 shadow-[0_4px_20px_rgba(0,0,0,0.06)] hover:shadow-[0_8px_30px_rgba(0,0,0,0.1)]",
            codeBadge:   dk ? "bg-black text-white border border-neutral-400" : "bg-slate-900 text-white",
            title:       dk ? "text-slate-100" : "text-slate-900",
            subtitle:    dk ? "text-slate-500" : "text-gray-400",
            divider:     dk ? "border-slate-800" : "border-gray-100",
            itemDivider: dk ? "border-slate-800" : "border-gray-50",
            insumoBtn:   dk ? "text-slate-300 hover:text-lime-400" : "text-slate-800 hover:text-lime-600",
            svgHover:    dk ? "text-lime-400" : "text-lime-500",
            ubicacion:   dk ? "text-slate-500" : "text-slate-400",
            tiempo:      dk ? "text-slate-600" : "text-gray-400",
            pctHigh:     dk ? "text-slate-300" : "text-slate-700",
            pctLow5:     dk ? "text-red-400" : "text-red-600",
            pctLow10:    dk ? "text-orange-400" : "text-orange-500",
            pctLow40:    dk ? "text-amber-400" : "text-amber-600",
            btnInsp:     dk ? "bg-[#b91c1c] text-white border border-[#b91c1c] hover:bg-[#991b1b]"
                            : "bg-[#0a0a0a] text-white hover:bg-[#1a1a1a]",
            camara:      dk ? "text-cyan-400 hover:bg-cyan-400/10" : "text-cyan-600 hover:bg-cyan-50",
            btn360:      dk ? "background:rgba(115,115,115,.18);color:#a3a3a3;border-color:rgba(115,115,115,.45)"
                            : "background:#e5e5e5;color:#262626;border-color:#737373;font-weight:900",
        };

        const tarjetaHtml = `
            <div class="rounded-2xl border overflow-hidden transition-[background-color,border-color,box-shadow] duration-300 ${T.card}">
                <div class="p-3 sm:p-4 lg:p-5 space-y-2.5">
                    <div class="flex justify-between items-start">
                        <div class="flex items-center gap-2">
                            <span class="text-[10px] font-black px-1.5 py-0.5 rounded-md ${T.codeBadge}">${zona.codigo_qr}</span>
                            <button onclick="event.stopPropagation(); alert('🚧 Visor 360° en desarrollo.');" class="btn-360 text-[9px] font-black uppercase px-1.5 py-1 rounded-lg cursor-pointer border flex items-center gap-1 shrink-0" style="${T.btn360}"><i data-lucide="camera" class="w-3 h-3 shrink-0"></i><span>360°</span></button>
                        </div>
                        <span class="text-[9px] font-black uppercase px-2 py-1 rounded-full border ${getEstiloNovedad(novedadTexto)}">
                            ${novedadTexto}
                        </span>
                    </div>

                    <div>
                        <h4 class="font-bold text-xs sm:text-sm leading-tight ${T.title}">${zona.nombre_area}</h4>
                        <p class="text-[9px] sm:text-[10px] leading-tight ${T.subtitle}">Piso ${zona.piso} — ${zona.gfh}</p>
                    </div>

                    ${esBloqueada ? `
                    <div class="rounded-xl px-3 py-2.5 flex items-center gap-2 ${bloqueo.clase}">
                        <span class="text-base leading-none">${bloqueo.icono}</span>
                        <span class="text-[10px] font-black uppercase tracking-wider">${bloqueo.texto}</span>
                    </div>` : ''}

                    <div class="pt-2 border-t space-y-1.5 ${T.divider}">
                        ${window._modoCompactoAreas ? (
                            // ── VERSIÓN COMPACTA: solo tipo de insumo + ubicación interna, sin %/tiempo/agotamiento ──
                            [...zona.insumos].sort((a, b) => Number(a.porcentaje_actual ?? 0) - Number(b.porcentaje_actual ?? 0)).map(insumo => {
                                const ubicacion = insumo.ubicacion_dentro_area || '';
                                return `
                                <div class="flex justify-between items-center text-xs gap-2">
                                    <button
                                        onclick="event.stopPropagation(); window.abrirRevisionInsumoIndividual('${insumo.id}')"
                                        class="font-bold hover:underline underline-offset-2 transition-colors text-left cursor-pointer flex items-center gap-1 group text-[11px] sm:text-xs min-w-0 ${T.insumoBtn}"
                                        title="Registrar seguimiento para este insumo">
                                        <span class="truncate">· ${window.obtenerTipoInsumoAgrupado ? window.obtenerTipoInsumoAgrupado(insumo.tipo_insumo) : insumo.tipo_insumo}</span>
                                    </button>
                                    ${ubicacion ? `<span class="text-[9px] font-semibold uppercase tracking-wide shrink-0 ${T.ubicacion}">${ubicacion}</span>` : ''}
                                </div>`;
                            }).join('')
                        ) : (
                            // ── VERSIÓN COMPLETA: tarjeta tal como ya la conocemos, con %/tiempo/agotamiento ──
                            [...zona.insumos].sort((a, b) => Number(a.porcentaje_actual ?? 0) - Number(b.porcentaje_actual ?? 0)).map(insumo => {
                                const tiempoTexto = calcularTiempoRelativo(insumo.ultima_actualizacion, ahoraRender);
                                const agotTexto   = calcularAgotamientoAvanzado(insumo);
                                const pct         = Number(insumo.porcentaje_actual);
                                const colorPct    = pct <= 5 ? T.pctLow5 : pct <= 10 ? T.pctLow10 : pct < 40 ? T.pctLow40 : T.pctHigh;
                                const ubicacion   = insumo.ubicacion_dentro_area || '';
                                return `
                                <div class="space-y-0.5">
                                    <div class="flex justify-between items-center text-xs">
                                        <button
                                            onclick="event.stopPropagation(); window.abrirRevisionInsumoIndividual('${insumo.id}')"
                                            class="font-bold hover:underline underline-offset-2 transition-colors text-left cursor-pointer flex items-center gap-1 group text-[11px] sm:text-xs ${T.insumoBtn}"
                                            title="Registrar seguimiento para este insumo">
                                            · ${window.obtenerTipoInsumoAgrupado ? window.obtenerTipoInsumoAgrupado(insumo.tipo_insumo) : insumo.tipo_insumo}
                                            <svg class="w-3 h-3 opacity-0 group-hover:opacity-100 transition-opacity ${T.svgHover}" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"/></svg>
                                        </button>
                                        <span class="font-black ${colorPct}">${pct}%</span>
                                    </div>
                                    ${ubicacion ? `<p class="text-[9px] font-semibold uppercase tracking-wide pl-2 ${T.ubicacion}">${ubicacion}</p>` : ''}
                                    <p class="text-[9px] italic pl-2 pb-1 ${T.tiempo}">${tiempoTexto} — ${agotTexto}</p>
                                </div>`;
                            }).join(`<div class="border-t my-1 ${T.itemDivider}"></div>`)
                        )}
                    </div>

                    <button
                            onclick="const btn=this; btn.innerHTML='⏳ CARGANDO...'; btn.disabled=true; btn.classList.add('opacity-60'); setTimeout(()=>window.ejecutarSeguimientoPorCodigo('${zona.codigo_qr}', btn), 80);"
                            class="w-full mt-2 py-2 text-[10px] sm:text-[11px] font-bold rounded-xl transition-colors shadow-sm ${T.btnInsp}">
                        INSPECCIÓN COMPLETA >
                    </button>
                </div>
            </div>
        `;
        htmlTarjetas.push(tarjetaHtml);
        });
    });
    cardsContainer.innerHTML = htmlTarjetas.join('');
    if (window.lucide) window.lucide.createIcons();
};

/** Muestra/oculta el panel de detalles (historial + ciclos) DENTRO del modal de
 *  revisión individual (abrirRevisionInsumoIndividual). Usa IDs con sufijo "modal-"
 *  para no chocar con los del modal secuencial de Inspección Completa si ambos
 *  llegaran a estar abiertos a la vez. */
window.toggleDetalleInsumoModal = (id) => {
    const detalle = document.getElementById("revision-insumo-detalle");
    const icono = document.getElementById("revision-insumo-icon-detalles");
    if (!detalle) return;

    const visible = !detalle.classList.contains("hidden");
    detalle.classList.toggle("hidden", visible);
    if (icono) icono.style.transform = visible ? "rotate(0deg)" : "rotate(180deg)";

    if (!visible) {
        const insumo = (window.misAreasHospital || []).find(item => item.id === id);
        if (insumo) renderizarGraficasInsumo(insumo, "modal-");
    }
};

/** Ajusta el "zoom" horizontal de una gráfica (más ancho = puntos más separados, menos
 *  amontonados) dentro de su contenedor con scroll horizontal nativo. `canvasId` es el id
 *  del <canvas>; se espera un div envoltorio con id `${canvasId}-scale` cuyo ancho en %
 *  se agranda/achica en cada clic. No depende de librerías externas de zoom/pinch: el
 *  scroll horizontal nativo del navegador (mouse, trackpad o touch) hace el resto, así
 *  que funciona igual en PC y en móviles sin plugins adicionales. */
window.ajustarZoomGrafica = (canvasId, delta) => {
    const scaleDiv = document.getElementById(`${canvasId}-scale`);
    if (!scaleDiv) return;
    const nivelActual = Number(scaleDiv.dataset.zoomLevel || 1);
    const nuevoNivel = Math.min(5, Math.max(1, nivelActual + delta));
    if (nuevoNivel === nivelActual) return;
    scaleDiv.dataset.zoomLevel = nuevoNivel;
    scaleDiv.style.width = `${nuevoNivel * 100}%`;
    const chartInstance = window.Chart?.getChart ? window.Chart.getChart(canvasId) : null;
    if (chartInstance) chartInstance.resize();
};

function renderizarGraficasInsumo(insumo, sufijoId = "") {
    if (!window.Chart) return;

    const historial = obtenerHistorialSeguimiento(insumo);
    const ciclos = obtenerCiclosInsumo(insumo, historial);
    const keyConsumo = `consumo-${sufijoId}${insumo.id}`;
    const keyCiclos = `ciclos-${sufijoId}${insumo.id}`;
    const dk = window._esOscuro !== false;
    const colorTitulo = dk ? "#94a3b8" : "#475569";

    window.graficosInsumosActivos[keyConsumo]?.destroy?.();
    window.graficosInsumosActivos[keyCiclos]?.destroy?.();

    const canvasConsumo = document.getElementById(`chart-consumo-insumo-${sufijoId}${insumo.id}`);
    if (canvasConsumo) {
        const esAdminGrafica = window.rolUsuarioActual === "admin";

        // Plugin que dibuja una "×" roja DEBAJO de cada fecha del eje inferior (no encima),
        // permitiendo borrar ese seguimiento puntual de la base de datos con un clic.
        // Las posiciones dibujadas se guardan en canvasConsumo._hitboxesEliminarSeguimiento
        // (en el mismo sistema de coordenadas que devuelve getBoundingClientRect, es decir,
        // SIN multiplicar por devicePixelRatio) para que el listener de clic detecte bien
        // sobre cuál "×" se hizo clic, y no sobre otra vecina.
        const pluginEliminarSeguimiento = {
            id: `eliminarSeguimiento-${sufijoId}${insumo.id}`,
            afterDraw(chart) {
                canvasConsumo._hitboxesEliminarSeguimiento = [];
                if (!esAdminGrafica) return; // solo admin puede ver/usar la "×"
                const ejeX = chart.scales.x;
                const ctx = chart.ctx;
                const hitboxes = [];
                const radio = 5;
                // ejeX.bottom es el borde inferior del área del eje (después de las etiquetas
                // de fecha, incluso si están rotadas); dibujamos un poco más abajo de eso.
                const yCentro = ejeX.bottom + 9;
                ctx.save();
                historial.forEach((p, idx) => {
                    if (!p.clave) return; // punto sintético, no se puede borrar
                    const xPix = ejeX.getPixelForValue(idx);
                    ctx.beginPath();
                    ctx.arc(xPix, yCentro, radio, 0, Math.PI * 2);
                    ctx.fillStyle = "#ef4444";
                    ctx.fill();
                    ctx.font = "bold 7px sans-serif";
                    ctx.fillStyle = "#ffffff";
                    ctx.textAlign = "center";
                    ctx.textBaseline = "middle";
                    ctx.fillText("×", xPix, yCentro + 0.5);
                    // Radio de detección de clic = radio visual + 1px de margen (área ajustada,
                    // para que el clic tenga que caer prácticamente sobre la "×" y no en otro lado).
                    hitboxes.push({ x: xPix, y: yCentro, radio: radio + 1, clave: p.clave, etiqueta: p.etiqueta, porcentaje: p.porcentaje });
                });
                ctx.restore();
                canvasConsumo._hitboxesEliminarSeguimiento = hitboxes;
            }
        };

        window.graficosInsumosActivos[keyConsumo] = new Chart(canvasConsumo.getContext("2d"), {
            type: "line",
            data: {
                labels: historial.map(p => p.etiqueta),
                datasets: [{
                    data: historial.map(p => p.porcentaje),
                    borderColor: dk ? "#e5e5e5" : "#171717",
                    backgroundColor: dk ? "rgba(229, 229, 229, 0.12)" : "rgba(23, 23, 23, 0.08)",
                    borderWidth: 2.5,
                    tension: 0.25,
                    fill: true,
                    pointBackgroundColor: dk ? "#ffffff" : "#171717"
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                // Reserva espacio extra debajo de todo el eje (etiquetas incluidas) para que
                // la fila de "×" quepa DEBAJO de las fechas, sin encimarse con ellas.
                layout: { padding: { bottom: esAdminGrafica ? 16 : 0 } },
                plugins: {
                    legend: { display: false },
                    title: { display: true, text: "Historial de existencia", font: { size: 10, weight: "bold" }, color: colorTitulo, padding: { top: 0, bottom: 6 } }
                },
                scales: {
                    y: { min: 0, max: 100, ticks: { stepSize: 20, font: { size: 9 }, color: dk ? "#d4d4d4" : "#475569" }, grid: { color: dk ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)" } },
                    x: { ticks: { font: { size: 9 }, color: dk ? "#d4d4d4" : "#475569" }, grid: { color: dk ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)" } }
                }
            },
            plugins: [pluginEliminarSeguimiento]
        });

        // Clic sobre una "×": identifica el seguimiento por su clave y lo elimina.
        // IMPORTANTE: las hitboxes están en el mismo sistema de coordenadas que
        // getBoundingClientRect() (coordenadas CSS "lógicas"), tal como Chart.js reporta
        // getPixelForValue() — por eso NO se multiplica por canvas.width/rect.width
        // (devicePixelRatio). Multiplicar por ese factor fue el bug que hacía que, en
        // pantallas con devicePixelRatio > 1, el clic pareciera "seleccionar" un punto
        // vecino distinto al que realmente se tocó.
        if (!canvasConsumo._listenerEliminarSeguimiento) {
            const buscarHit = (evento) => {
                const hitboxes = canvasConsumo._hitboxesEliminarSeguimiento || [];
                if (!hitboxes.length) return null;
                const rect = canvasConsumo.getBoundingClientRect();
                const clicX = evento.clientX - rect.left;
                const clicY = evento.clientY - rect.top;
                return hitboxes.find(h => Math.hypot(h.x - clicX, h.y - clicY) <= h.radio) || null;
            };
            canvasConsumo._listenerEliminarSeguimiento = (evento) => {
                const hit = buscarHit(evento);
                if (hit) window.eliminarSeguimientoHistorial(insumo.id, hit.clave);
            };
            canvasConsumo.addEventListener("click", canvasConsumo._listenerEliminarSeguimiento);

            // Cambia el cursor a "pointer" solo cuando el mouse está justo sobre una "×",
            // para que quede claro dónde hay que hacer clic (y no en cualquier parte).
            canvasConsumo._moverEliminarSeguimiento = (evento) => {
                canvasConsumo.style.cursor = buscarHit(evento) ? "pointer" : "default";
            };
            canvasConsumo.addEventListener("mousemove", canvasConsumo._moverEliminarSeguimiento);
        }
    }

    const canvasCiclos = document.getElementById(`chart-ciclos-insumo-${sufijoId}${insumo.id}`);
    if (canvasCiclos) {
        window.graficosInsumosActivos[keyCiclos] = new Chart(canvasCiclos.getContext("2d"), {
            type: "bar",
            data: {
                labels: ciclos.ciclos.length ? ciclos.ciclos.map((_, idx) => `Ciclo ${idx + 1}`) : ["Sin ciclos"],
                datasets: [{
                    data: ciclos.ciclos.length ? ciclos.ciclos : [0],
                    backgroundColor: "#737373",
                    borderRadius: 4,
                    // minBarLength: asegura que barras con un valor muy pequeño (p. ej. un
                    // ciclo de 1 día en una escala de 0 a 25) sigan siendo visibles. Sin esto,
                    // Chart.js puede "perder" barras cuya altura resulta menor que el radio de
                    // las esquinas redondeadas, dejando solo el espacio vacío.
                    minBarLength: 4
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    title: { display: true, text: "Duración de ciclos en días", font: { size: 10, weight: "bold" }, color: colorTitulo, padding: { top: 0, bottom: 6 } }
                },
                scales: {
                    y: { beginAtZero: true, ticks: { font: { size: 9 }, color: dk ? "#d4d4d4" : "#475569" }, grid: { color: dk ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)" } },
                    x: { ticks: { font: { size: 9 }, color: dk ? "#d4d4d4" : "#475569" }, grid: { color: dk ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)" } }
                }
            }
        });
    }
}

// Documento único y compartido en Firebase donde vive la Ruta Personalizada
// (así todos los dispositivos/usuarios ven y editan la misma ruta, en vez de cada navegador la suya)
const refRutaGlobal = () => doc(db, "configuracion_app", "ruta_global");

// Documento único donde se registran los IDs de insumos eliminados recientemente
// (con fecha en milisegundos, cliente). Permite que la sincronización incremental
// detecte borrados sin tener que recargar los 1500 documentos completos.
const refBorradosGlobal = () => doc(db, "configuracion_app", "eliminados_recientes");
const VENTANA_BORRADOS_MS = 48 * 60 * 60 * 1000; // se conservan 48h, luego se podan

async function cargarRutaPersonalizada() {
    try {
        const snap = await getDoc(refRutaGlobal());
        const ids = snap.exists() ? snap.data().ids : [];
        window.rutaPersonalizadaIds = Array.isArray(ids) ? ids : [];
    } catch (err) {
        console.error("❌ Error cargando la ruta personalizada desde Firebase:", err);
        window.rutaPersonalizadaIds = window.rutaPersonalizadaIds || [];
    }
    if (typeof window.actualizarBadgeRutas === "function") window.actualizarBadgeRutas();
}

async function guardarRutaPersonalizada() {
    try {
        await setDoc(refRutaGlobal(), {
            ids: window.rutaPersonalizadaIds || [],
            actualizado: serverTimestamp()
        });
    } catch (err) {
        console.error("❌ Error guardando la ruta personalizada en Firebase:", err);
    }
}

function obtenerInsumosRuta() {
    const idsValidos = new Set((window.misAreasHospital || []).map(item => item.id));
    const idsOriginales = window.rutaPersonalizadaIds || [];
    const idsFiltrados = idsOriginales.filter(id => idsValidos.has(id));
    window.rutaPersonalizadaIds = idsFiltrados;
    // Solo escribir en Firestore si realmente se quitó algún id obsoleto (insumo eliminado).
    // Antes se escribía en CADA render de la pestaña "Rutas", aunque nada hubiera cambiado.
    if (idsFiltrados.length !== idsOriginales.length) {
        guardarRutaPersonalizada();
    }
    return window.rutaPersonalizadaIds
        .map(id => (window.misAreasHospital || []).find(item => item.id === id))
        .filter(Boolean);
}

/** Muestra/oculta el panel de detalles (historial + ciclos) de una tarjeta de insumo
 *  dentro de la vista Rutas — cada insumo de la ruta personalizada tiene su propio botón. */
window.toggleDetalleInsumo = (id) => {
    const detalle = document.getElementById(`detalle-insumo-${id}`);
    const icono = document.getElementById(`icon-insumo-${id}`);
    if (!detalle) return;

    const visible = !detalle.classList.contains("hidden");
    detalle.classList.toggle("hidden", visible);
    if (icono) icono.style.transform = visible ? "rotate(0deg)" : "rotate(180deg)";

    if (!visible) {
        const insumo = (window.misAreasHospital || []).find(item => item.id === id);
        if (insumo) renderizarGraficasInsumo(insumo);
    }
};

function renderizarFilaRuta(insumo, indice) {
    const estado = window.obtenerEstadoExistencia(insumo.porcentaje_actual);
    const historial = obtenerHistorialSeguimiento(insumo);
    const ciclos = obtenerCiclosInsumo(insumo, historial);
    const novedad = obtenerNovedadVisual(insumo);
    const mostrarNovedad = !esNovedadNormal(novedad);
    // Fecha y hora exacta del último seguimiento registrado
    const ultimoSeguimientoTexto = (() => {
        // 1. Intentar desde historial_seguimientos (más preciso — tiene fecha_iso, fecha y hora)
        const historial = Array.isArray(insumo.historial_seguimientos) ? insumo.historial_seguimientos : [];
        if (historial.length > 0) {
            // Ordenar por fecha_iso descendente y tomar el último
            const ordenado = [...historial].sort((a, b) => {
                const fa = new Date(a.fecha_iso || a.fecha_registro || a.timestamp || 0);
                const fb = new Date(b.fecha_iso || b.fecha_registro || b.timestamp || 0);
                return fb - fa;
            });
            const ult = ordenado[0];
            // Si tiene fecha + hora separados (formato dd/mm/aaaa HH:mm)
            if (ult.fecha && ult.hora) {
                return `${ult.fecha} ${ult.hora}`;
            }
            // Si tiene fecha_iso (ISO 8601)
            if (ult.fecha_iso) {
                const d = new Date(ult.fecha_iso);
                if (!isNaN(d)) {
                    return d.toLocaleString("es-CO", {
                        day: "2-digit", month: "2-digit", year: "2-digit",
                        hour: "2-digit", minute: "2-digit", hour12: false
                    }).replace(",", "");
                }
            }
        }
        // 2. Fallback: ultima_actualizacion (Firestore Timestamp o ISO)
        const ts = insumo.ultima_actualizacion;
        if (!ts) return "Sin registro";
        let fecha;
        if (ts && typeof ts === "object" && ts.seconds) fecha = new Date(ts.seconds * 1000);
        else if (ts instanceof Date) fecha = ts;
        else { fecha = new Date(ts); if (isNaN(fecha)) return "Sin registro"; }
        return fecha.toLocaleString("es-CO", {
            day: "2-digit", month: "2-digit", year: "2-digit",
            hour: "2-digit", minute: "2-digit", hour12: false
        }).replace(",", "");
    })();

    const dk = window._esOscuro !== false;
    const F = {
        article:    dk ? "bg-[#141b2b] border-slate-700 hover:border-lime-500 shadow-[0_2px_10px_rgba(0,0,0,0.2)]"
                       : "bg-white border-slate-200 hover:border-lime-400/60 shadow-sm",
        codeBadge:  dk ? "bg-black text-white border border-neutral-400" : "bg-slate-900 text-white",
        num:        dk ? "text-slate-500" : "text-slate-400",
        title:      dk ? "text-slate-100" : "text-slate-900",
        subtitle:   dk ? "text-slate-500" : "text-slate-400",
        arrowBtn:   dk ? "bg-slate-800 text-slate-400 active:bg-slate-700" : "bg-slate-100 text-slate-600 active:bg-slate-200",
        removeBtn:  dk ? "bg-slate-800 text-slate-400 active:bg-red-950 active:text-red-400"
                       : "bg-slate-100 text-slate-500 active:bg-red-50 active:text-red-600",
        removeBtnDk:dk ? "bg-slate-800 text-slate-400 hover:bg-red-950 hover:text-red-400"
                       : "bg-slate-100 text-slate-500 hover:bg-red-50 hover:text-red-600",
        metaLabel:  dk ? "text-slate-500" : "text-slate-400",
        metaVal:    dk ? "text-slate-100" : "text-slate-900",
        detailBtn:  dk ? "bg-slate-800 text-red-400 active:bg-slate-700 border border-slate-700"
                       : "bg-slate-100 text-red-700 active:bg-slate-200",
        detailBtnDk:dk ? "bg-slate-800 text-red-400 hover:bg-slate-700 border border-slate-700"
                       : "bg-slate-100 text-red-700 hover:bg-slate-200",
        detailBorder:dk? "border-slate-800" : "border-slate-100",
        detailPanel: dk ? "bg-slate-950 border-slate-700 text-slate-400" : "bg-slate-50 border-slate-100 text-slate-600",
        detailTitle: dk ? "text-slate-200" : "text-slate-900",
        chartPanel:  dk ? "bg-slate-950 border-slate-700" : "bg-slate-50 border-slate-100",
    };

    return `
        <article class="rounded-2xl border transition-[background-color,border-color,box-shadow] duration-300 overflow-hidden ${F.article}">
            <!-- ═══ Layout móvil compacto (oculto en lg+) ═══ -->
            <div class="lg:hidden p-3 space-y-2">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-1.5 flex-wrap">
                            <span class="text-[10px] font-black px-1.5 py-0.5 rounded-md shrink-0 ${F.codeBadge}">${insumo.codigo_qr || "SIN-QR"}</span>
                            <span class="text-[9px] font-black uppercase shrink-0 ${F.num}">#${indice + 1}</span>
                        </div>
                        <p class="text-xs font-black mt-1 leading-tight truncate ${F.title}">${insumo.nombre_area || "Area sin nombre"}</p>
                        <p class="text-[9px] font-bold uppercase mt-0.5 truncate ${F.subtitle}">${window.obtenerTipoInsumoAgrupado(insumo.tipo_insumo)} · ${insumo.ubicacion_dentro_area || "Sin ubicación"}</p>
                        <p class="text-[9px] mt-0.5 flex items-center gap-1 flex-wrap ${F.subtitle}"><svg class="w-2.5 h-2.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span class="font-semibold">${ultimoSeguimientoTexto}</span></p>
                    </div>
                    <div class="flex gap-1 shrink-0">
                        <button onclick="window.moverInsumoRuta(${indice}, -1)" class="w-7 h-7 rounded-lg flex items-center justify-center ${F.arrowBtn}"><i data-lucide="arrow-up" class="w-3 h-3"></i></button>
                        <button onclick="window.moverInsumoRuta(${indice}, 1)"  class="w-7 h-7 rounded-lg flex items-center justify-center ${F.arrowBtn}"><i data-lucide="arrow-down" class="w-3 h-3"></i></button>
                        <button onclick="window.quitarInsumoRuta('${insumo.id}')" class="w-7 h-7 rounded-lg flex items-center justify-center ${F.removeBtn}"><i data-lucide="x" class="w-3 h-3"></i></button>
                    </div>
                </div>
                <div class="flex items-center justify-between gap-2 flex-wrap">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="inline-flex items-center text-[8px] leading-tight font-black uppercase px-2 py-1 rounded-full ${estado.badgeCromatico}" title="${estado.texto}">${obtenerEstadoCompacto(estado.texto)}</span>
                        ${mostrarNovedad ? `<span class="inline-flex items-center text-[8px] leading-tight font-black uppercase px-2 py-1 rounded-full border ${obtenerClaseNovedadRuta(novedad)}" title="${novedad}">${novedad}</span>` : ""}
                    </div>
                    <div class="flex items-center gap-3 text-right">
                        <div><p class="text-[8px] uppercase font-black leading-none ${F.metaLabel}">Existencia</p><p class="text-sm font-black leading-tight ${F.metaVal}">${Number(insumo.porcentaje_actual || 0)}%</p></div>
                        <div><p class="text-[8px] uppercase font-black leading-none ${F.metaLabel}">Promedio</p><p class="text-sm font-black leading-tight ${F.metaVal}">${ciclos.promedio ? `${ciclos.promedio}d` : "—"}</p></div>
                    </div>
                </div>
                <div class="flex gap-2 pt-1">
                    <button onclick="window.toggleDetalleInsumo('${insumo.id}')" class="flex-1 text-[10px] font-black uppercase py-2 rounded-lg flex items-center justify-center gap-1 ${F.detailBtn}">Detalles <i data-lucide="chevron-down" class="w-3.5 h-3.5" id="icon-insumo-${insumo.id}"></i></button>
                    <button onclick="window.abrirRevisionInsumoIndividual('${insumo.id}')" class="flex-1 bg-lime-400 text-white active:bg-lime-300 text-[10px] font-black uppercase py-2 rounded-lg">Revisar</button>
                </div>
            </div>

            <!-- ═══ Layout desktop (oculto en móvil) ═══ -->
            <div class="hidden lg:grid grid-cols-12 gap-3 items-center p-4">
                <div class="col-span-1 flex flex-col gap-2">
                    <button onclick="window.moverInsumoRuta(${indice}, -1)" class="w-8 h-8 rounded-lg flex items-center justify-center ${F.arrowBtn.replace('active:', 'hover:')}" title="Subir"><i data-lucide="arrow-up" class="w-3.5 h-3.5"></i></button>
                    <button onclick="window.moverInsumoRuta(${indice}, 1)"  class="w-8 h-8 rounded-lg flex items-center justify-center ${F.arrowBtn.replace('active:', 'hover:')}" title="Bajar"><i data-lucide="arrow-down" class="w-3.5 h-3.5"></i></button>
                </div>
                <div class="col-span-3">
                    <div class="flex items-center gap-2">
                        <span class="text-[11px] font-black px-2 py-0.5 rounded-md ${F.codeBadge}">${insumo.codigo_qr || "SIN-QR"}</span>
                        <span class="text-[10px] font-black uppercase ${F.num}">#${indice + 1}</span>
                    </div>
                    <p class="text-xs font-black mt-1 leading-tight ${F.title}">${insumo.nombre_area || "Area sin nombre"}</p>
                    <p class="text-[10px] font-bold uppercase mt-0.5 ${F.subtitle}">Piso ${insumo.piso || ""} - ${insumo.gfh || ""}</p>
                    <p class="text-[10px] mt-0.5 flex items-center gap-1 ${F.subtitle}"><svg class="w-2.5 h-2.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg><span class="font-semibold">${ultimoSeguimientoTexto}</span></p>
                </div>
                <div class="col-span-3">
                    <p class="text-xs font-black ${F.title}">${window.obtenerTipoInsumoAgrupado(insumo.tipo_insumo)}</p>
                    <p class="text-[10px] font-bold uppercase mt-0.5 ${F.subtitle}">${insumo.ubicacion_dentro_area || "Ubicacion no registrada"}</p>
                </div>
                <div class="col-span-1">
                    <span class="inline-flex max-w-[96px] items-center justify-center text-center text-[8px] leading-tight font-black uppercase px-2 py-1 rounded-full ${estado.badgeCromatico}" title="${estado.texto}">${obtenerEstadoCompacto(estado.texto)}</span>
                    ${mostrarNovedad ? `<span class="mt-1 inline-flex max-w-[112px] items-center justify-center text-center text-[8px] leading-tight font-black uppercase px-2 py-1 rounded-full border ${obtenerClaseNovedadRuta(novedad)}" title="${novedad}">${novedad}</span>` : ""}
                </div>
                <div class="col-span-1">
                    <p class="text-[10px] uppercase font-black ${F.metaLabel}">Existencia</p>
                    <p class="text-sm font-black ${F.metaVal}">${Number(insumo.porcentaje_actual || 0)}%</p>
                </div>
                <div class="col-span-1">
                    <p class="text-[10px] uppercase font-black ${F.metaLabel}">Promedio</p>
                    <p class="text-sm font-black ${F.metaVal}">${ciclos.promedio ? `${ciclos.promedio} dias` : "Sin ciclos"}</p>
                </div>
                <div class="col-span-2 flex flex-col items-end gap-2">
                    <button onclick="window.quitarInsumoRuta('${insumo.id}')" class="w-9 h-9 rounded-xl flex items-center justify-center transition-colors ${F.removeBtnDk}" title="Quitar"><i data-lucide="x" class="w-3.5 h-3.5"></i></button>
                    <div class="flex flex-wrap justify-end gap-2">
                        <button onclick="window.toggleDetalleInsumo('${insumo.id}')" class="text-[11px] font-black uppercase px-3 py-2 rounded-xl flex items-center gap-1 transition-colors ${F.detailBtnDk}">Detalles <i data-lucide="chevron-down" class="w-3.5 h-3.5" id="icon-insumo-${insumo.id}"></i></button>
                        <button onclick="window.abrirRevisionInsumoIndividual('${insumo.id}')" class="bg-lime-400 text-white hover:bg-lime-300 text-[11px] font-black uppercase px-3 py-2 rounded-xl transition-colors">Revisar</button>
                    </div>
                </div>
            </div>
            <div id="detalle-insumo-${insumo.id}" class="hidden px-3 pb-3 lg:px-4 lg:pb-4">
                <div class="grid grid-cols-2 lg:grid-cols-12 gap-2 lg:gap-4 pt-3 border-t ${F.detailBorder}">
                    <div class="col-span-2 lg:col-span-3 grid grid-cols-2 lg:grid-cols-1 gap-1.5 rounded-xl border p-2.5 lg:p-4 text-[10px] lg:text-xs ${F.detailPanel}">
                        <p><span class="font-black block lg:inline ${F.detailTitle}">Novedad:</span> ${obtenerNovedadVisual(insumo)}</p>
                        <p><span class="font-black block lg:inline ${F.detailTitle}">Seguimientos:</span> ${historial.length}</p>
                        <p><span class="font-black block lg:inline ${F.detailTitle}">Ciclos:</span> ${ciclos.ciclos.length}</p>
                        <p><span class="font-black block lg:inline ${F.detailTitle}">Promedio:</span> ${ciclos.promedio ? `${ciclos.promedio} dias` : "Sin datos"}</p>
                    </div>
                    <div class="h-36 lg:h-48 lg:col-span-5 rounded-xl border p-2 lg:p-3 ${F.chartPanel}"><canvas id="chart-consumo-insumo-${insumo.id}"></canvas></div>
                    <div class="h-36 lg:h-48 lg:col-span-4 rounded-xl border p-2 lg:p-3 ${F.chartPanel}"><canvas id="chart-ciclos-insumo-${insumo.id}"></canvas></div>
                </div>
            </div>
        </article>
    `;
}

window.renderizarVistaRutas = () => {
    const contenedor = document.getElementById("contenedor-vista-cards");
    if (!contenedor) return;

    Object.values(window.graficosInsumosActivos || {}).forEach(chart => chart?.destroy?.());
    window.graficosInsumosActivos = {};

    const insumosRuta = obtenerInsumosRuta();
    const idsEnRuta = new Set(window.rutaPersonalizadaIds || []);
    contenedor.className = "space-y-4 block";
    const dk = window._esOscuro !== false;
    const TR = {
        panel:   dk ? "bg-[#141b2b] border-slate-700 shadow-[0_2px_10px_rgba(0,0,0,0.2)]" : "bg-white border-slate-200 shadow-sm",
        title:   dk ? "text-slate-100" : "text-slate-900",
        subtitle:dk ? "text-slate-500" : "text-slate-400",
        input:   dk ? "bg-slate-950 border-slate-700 text-slate-300 focus:ring-lime-400 placeholder-slate-600"
                    : "bg-slate-50 border-slate-200 text-slate-700 focus:ring-lime-500",
        suggest: dk ? "bg-[#141b2b] border-slate-700" : "bg-white border-slate-200",
        addBtn:  dk ? "bg-lime-400 text-white hover:bg-lime-300" : "bg-slate-900 text-white hover:bg-slate-800",
        empty:   dk ? "bg-[#141b2b] border-slate-700 text-slate-500" : "bg-white border-slate-200 text-slate-400",
    };
    window._TR = TR; // exponer para renderizarFilaRuta

    contenedor.innerHTML = `
        <section class="rounded-2xl border p-4 space-y-4 overflow-visible ${TR.panel}">
            <div class="grid grid-cols-1 xl:grid-cols-[minmax(220px,0.8fr)_minmax(0,1.4fr)] xl:items-center gap-4">
                <div class="min-w-0">
                    <h3 class="text-sm font-black ${TR.title}">Ruta personalizada de seguimiento</h3>
                    <p class="text-[10px] font-bold uppercase mt-1 ${TR.subtitle}">Agrega insumos individuales y ordenalos segun el recorrido.</p>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] gap-2 w-full min-w-0">
                    <div class="relative min-w-0">
                        <input id="buscador-insumo-ruta" type="text" autocomplete="off" placeholder="Buscar por codigo, nombre de area, insumo o ubicacion..." oninput="window.buscarInsumosRuta(this.value)" onfocus="window.buscarInsumosRuta(this.value)" onkeydown="if(event.key==='Escape'){document.getElementById('sugerencias-insumo-ruta')?.classList.add('hidden');this.blur();}" class="w-full min-w-0 max-w-full rounded-xl px-3 py-2 text-[11px] font-bold focus:outline-none focus:ring-1 border ${TR.input}">
                        <input id="selector-insumo-ruta" type="hidden">
                        <div id="sugerencias-insumo-ruta" class="hidden absolute left-0 right-0 top-full mt-1 rounded-xl shadow-xl z-40 max-h-72 overflow-y-auto border ${TR.suggest}"></div>
                    </div>
                    <button onclick="window.agregarInsumoRuta()" class="text-[11px] font-black uppercase px-4 py-2 rounded-xl whitespace-nowrap transition-colors ${TR.addBtn}">Agregar a ruta</button>
                </div>
            </div>
        </section>
        <section id="lista-ruta-insumos" class="space-y-3">
            ${insumosRuta.length
                ? insumosRuta.map((insumo, indice) => renderizarFilaRuta(insumo, indice)).join("")
                : `<div class="rounded-2xl border p-8 text-center text-xs font-bold ${TR.empty}">Aun no has agregado insumos a esta ruta.</div>`}
        </section>
    `;

    if (window.lucide) lucide.createIcons();

    // ── Cerrar sugerencias al hacer clic fuera del buscador ──
    // Usar setTimeout para que no entre en conflicto con el onfocus del input
    setTimeout(() => {
        const manejadorClickFuera = (e) => {
            const input = document.getElementById("buscador-insumo-ruta");
            const caja  = document.getElementById("sugerencias-insumo-ruta");
            if (!input || !caja) {
                document.removeEventListener("click", manejadorClickFuera);
                return;
            }
            // Si el click NO fue dentro del input NI dentro de la caja de sugerencias
            if (!input.contains(e.target) && !caja.contains(e.target)) {
                caja.classList.add("hidden");
            }
        };
        // Remover listener anterior si existe para evitar duplicados
        if (window._manejadorClickFueraRuta) {
            document.removeEventListener("click", window._manejadorClickFueraRuta);
        }
        window._manejadorClickFueraRuta = manejadorClickFuera;
        document.addEventListener("click", manejadorClickFuera);
    }, 100);
};

window.buscarInsumosRuta = (termino = "") => {
    const caja = document.getElementById("sugerencias-insumo-ruta");
    const selector = document.getElementById("selector-insumo-ruta");
    if (!caja || !selector) return;

    // Si el campo está vacío, ocultar sugerencias y limpiar selector
    if (!termino || !termino.trim()) {
        caja.classList.add("hidden");
        caja.innerHTML = "";
        selector.value = "";
        return;
    }

    selector.value = "";

    const idsEnRuta = new Set(window.rutaPersonalizadaIds || []);
    const terminoNormalizado = normalizarTexto(termino);
    const candidatos = (window.misAreasHospital || [])
        .filter(item => !idsEnRuta.has(item.id))
        .filter(item => {
            if (!terminoNormalizado) return true;
            const textoBusqueda = [
                item.codigo_qr,
                item.nombre_area,
                item.gfh,
                item.piso,
                item.tipo_insumo,
                window.obtenerTipoInsumoAgrupado(item.tipo_insumo),
                item.ubicacion_dentro_area
            ].map(normalizarTexto).join(" ");
            return textoBusqueda.includes(terminoNormalizado);
        })
        .sort((a, b) => String(a.codigo_qr || "").localeCompare(String(b.codigo_qr || ""), "es", { numeric: true, sensitivity: "base" }))
        .slice(0, 8);

    if (candidatos.length === 0) {
        const dkVacio = window._esOscuro !== false;
        caja.innerHTML = `<div class="p-3 text-xs font-bold ${dkVacio ? "text-slate-500" : "text-slate-400"} text-center">No hay coincidencias disponibles</div>`;
        caja.classList.remove("hidden");
        return;
    }

    const dk = window._esOscuro !== false;
    const itemClase = dk ? "hover:bg-slate-800 border-slate-800" : "hover:bg-slate-50 border-slate-100";
    const tituloClase = dk ? "text-slate-100" : "text-slate-900";
    const subClase = dk ? "text-slate-500" : "text-slate-400";

    caja.innerHTML = candidatos.map(item => `
        <button type="button" onclick="window.seleccionarInsumoRuta('${item.id}')" class="w-full text-left p-3 ${itemClase} border-b last:border-b-0 transition-colors">
            <div class="flex items-center justify-between gap-3">
                <span class="bg-slate-900 text-white text-[10px] font-black px-2 py-0.5 rounded-md shrink-0">${item.codigo_qr || "SIN-QR"}</span>
                <span class="text-[10px] ${subClase} font-black uppercase truncate">${window.obtenerTipoInsumoAgrupado(item.tipo_insumo)}</span>
            </div>
            <p class="text-xs font-black ${tituloClase} mt-1 truncate">${item.nombre_area || "Area sin nombre"}</p>
            <p class="text-[10px] ${subClase} font-bold uppercase mt-0.5 truncate">${item.ubicacion_dentro_area || "Sin ubicacion"} - Piso ${item.piso || ""} - ${item.gfh || ""}</p>
        </button>
    `).join("");
    caja.classList.remove("hidden");
};

window.seleccionarInsumoRuta = (id) => {
    const item = (window.misAreasHospital || []).find(insumo => insumo.id === id);
    const input = document.getElementById("buscador-insumo-ruta");
    const selector = document.getElementById("selector-insumo-ruta");
    const caja = document.getElementById("sugerencias-insumo-ruta");
    if (!item || !input || !selector) return;

    selector.value = id;
    input.value = `${item.codigo_qr || "SIN-QR"} - ${item.nombre_area || "Area sin nombre"} - ${window.obtenerTipoInsumoAgrupado(item.tipo_insumo)} - ${item.ubicacion_dentro_area || "Sin ubicacion"}`;
    caja?.classList.add("hidden");
};

window.agregarInsumoRuta = () => {
    const selector = document.getElementById("selector-insumo-ruta");
    const id = selector?.value;
    if (!id || (window.rutaPersonalizadaIds || []).includes(id)) return;
    window.rutaPersonalizadaIds.push(id);
    guardarRutaPersonalizada();
    if (typeof window.actualizarBadgeRutas === "function") window.actualizarBadgeRutas();
    window.renderizarVistaRutas();
};

window.quitarInsumoRuta = (id) => {
    window.rutaPersonalizadaIds = (window.rutaPersonalizadaIds || []).filter(itemId => itemId !== id);
    guardarRutaPersonalizada();
    if (typeof window.actualizarBadgeRutas === "function") window.actualizarBadgeRutas();
    window.renderizarVistaRutas();
};

window.moverInsumoRuta = (indice, direccion) => {
    const ids = window.rutaPersonalizadaIds || [];
    const nuevoIndice = indice + direccion;
    if (nuevoIndice < 0 || nuevoIndice >= ids.length) return;
    const [item] = ids.splice(indice, 1);
    ids.splice(nuevoIndice, 0, item);
    window.rutaPersonalizadaIds = ids;
    guardarRutaPersonalizada();
    window.renderizarVistaRutas();
};

window.ejecutarSeguimientoPorCodigo = (codigo) => {
    console.log("Navegando a:", codigo);
    // Aquí puedes poner tu lógica de redirección o modal
};

/** Guarda la marca de tiempo más reciente vista en los documentos ya cargados,
 *  para poder pedir después solo "lo que cambió desde entonces" en vez de
 *  releer los 1500 documentos completos cada vez. */
function _actualizarMarcaSincronizacion(lista) {
    let maxMillis = 0;
    (lista || []).forEach(item => {
        const ts = item?.ultima_actualizacion;
        const millis = typeof ts?.toMillis === "function" ? ts.toMillis() : 0;
        if (millis > maxMillis) maxMillis = millis;
    });
    if (maxMillis > 0) window._marcaUltimaSincronizacion = new Date(maxMillis);
}

// ── Caché local (localStorage) para evitar la carga completa de 1500 lecturas
// cada vez que se ABRE la app en un dispositivo. -----------------------------
// Antes, cada apertura de página llamaba cargarDatos() (1500 lecturas), sin
// importar si el dispositivo ya la había cargado minutos antes. Con varios
// dispositivos abriendo/cerrando la app durante el turno, eso es lo que
// dispara picos grandes de lecturas facturables.
//
// Ahora, cada vez que se cargan datos (completos o incrementales) se guarda
// una copia en localStorage (por dispositivo/navegador, no cuesta lecturas de
// Firestore). Al abrir la app, si hay una copia reciente, se usa esa copia
// para pintar la UI al instante (0 lecturas) y luego se hace una sincronización
// incremental (unas pocas lecturas) para traer solo lo que cambió desde
// entonces. Solo se hace la carga completa de 1500 si no hay caché o quedó
// vieja (más allá de VIGENCIA_CACHE_LOCAL_MS).
const CLAVE_CACHE_DATOS    = "sani_cache_datos_v1";
const CLAVE_CACHE_MARCA    = "sani_cache_marca_v1";
const CLAVE_CACHE_GUARDADA = "sani_cache_guardada_en_v1";
// Debe quedar por debajo de VENTANA_BORRADOS_MS (48h): pasado ese punto, un
// borrado hecho por otro dispositivo ya podría no estar en el documento de
// "eliminados_recientes" y no se detectaría solo con sincronización incremental.
const VIGENCIA_CACHE_LOCAL_MS = 12 * 60 * 60 * 1000; // 12 horas

function _guardarCacheLocal() {
    try {
        localStorage.setItem(CLAVE_CACHE_DATOS, JSON.stringify(window.misAreasHospital || []));
        localStorage.setItem(CLAVE_CACHE_MARCA, (window._marcaUltimaSincronizacion || new Date(0)).toISOString());
        localStorage.setItem(CLAVE_CACHE_GUARDADA, String(Date.now()));
    } catch (err) {
        // localStorage lleno o no disponible: no es crítico, simplemente no se
        // podrá reusar caché en la próxima apertura (se hará carga completa).
        console.warn("⚠️ No se pudo guardar la caché local de datos:", err);
    }
}

function _cargarCacheLocal() {
    try {
        const guardadaEn = Number(localStorage.getItem(CLAVE_CACHE_GUARDADA) || 0);
        if (!guardadaEn || (Date.now() - guardadaEn) > VIGENCIA_CACHE_LOCAL_MS) return null;

        const datosTexto = localStorage.getItem(CLAVE_CACHE_DATOS);
        const marcaTexto = localStorage.getItem(CLAVE_CACHE_MARCA);
        if (!datosTexto || !marcaTexto) return null;

        const datos = JSON.parse(datosTexto);
        const marca = new Date(marcaTexto);
        if (!Array.isArray(datos) || datos.length === 0 || Number.isNaN(marca.getTime())) return null;

        return { datos, marca };
    } catch (err) {
        console.warn("⚠️ Caché local de datos corrupta, se ignora:", err);
        return null;
    }
}

/** Refresca toda la UI (filtros, analítica, alertas, tarjetas) a partir de
 *  window.misAreasHospital ya actualizado en memoria — sin tocar Firestore.
 *  La usan tanto la carga completa como la sincronización incremental. */
function refrescarUIConDatosActuales() {
    window._invalidarCacheCiclos();
    if (typeof window.actualizarAnaliticaDesdeDatos === "function") {
        window.actualizarAnaliticaDesdeDatos(window.misAreasHospital);
    }
    // Alertas siempre con datos COMPLETOS — llamada directa independiente de filtros
    if (typeof window.actualizarPanelAlertas === "function") {
        window.actualizarPanelAlertas(window.misAreasHospital);
    }
    poblarFiltros();
    aplicarVisibilidadFiltros(window.vistaSeguimientoActual || "areas");
    window.filtrarYRenderizar();
}

/** Carga COMPLETA de los 1500 documentos (1500 lecturas). Se usa al abrir la
 *  app y, periódicamente, para reconciliar eliminaciones — ver
 *  sincronizarSiCorresponde(), porque una consulta incremental no puede
 *  detectar documentos que ya no existen. */
async function cargarDatos() {
    try {
        const querySnapshot = await getDocs(collection(db, "areas_hospital"));
        window.misAreasHospital = querySnapshot.docs.map(d => ({ id: d.id, ...d.data() }));
        _actualizarMarcaSincronizacion(window.misAreasHospital);
        _guardarCacheLocal();
        await cargarRutaPersonalizada();
        refrescarUIConDatosActuales();
    } catch (err) {
        console.error("❌ Error al cargar:", err);
    }
}

/** Sincronización INCREMENTAL: solo trae los documentos cuyo campo
 *  `ultima_actualizacion` es posterior a la última vez que sincronizamos.
 *  Con 1500 insumos esto normalmente cuesta unas pocas lecturas en vez de
 *  1500, así que se puede llamar seguido sin agotar la cuota gratuita.
 *  También revisa el documento de "eliminados_recientes" (1 lectura extra,
 *  fija) para poder quitar localmente los insumos que otro dispositivo haya
 *  borrado — así ya no hace falta una recarga completa periódica solo para
 *  detectar borrados. */
async function sincronizarIncremental() {
    try {
        if (!window._marcaUltimaSincronizacion) {
            await cargarDatos(); // aún no hay marca de referencia: carga completa
            return;
        }
        const q = query(
            collection(db, "areas_hospital"),
            where("ultima_actualizacion", ">", window._marcaUltimaSincronizacion)
        );
        const snap = await getDocs(q);

        let huboCambios = false;

        if (!snap.empty) {
            const cambios = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            const porId = new Map((window.misAreasHospital || []).map(item => [item.id, item]));
            cambios.forEach(item => porId.set(item.id, item));
            window.misAreasHospital = Array.from(porId.values());
            _actualizarMarcaSincronizacion(cambios);
            huboCambios = true;
        }

        // Revisar borrados de otros dispositivos (1 lectura fija, barata)
        try {
            const snapBorrados = await getDoc(refBorradosGlobal());
            if (snapBorrados.exists()) {
                const items = snapBorrados.data().items || [];
                const marcaBorrados = window._marcaUltimaLecturaBorrados || 0;
                const nuevosBorrados = items.filter(it => (it.fecha || 0) > marcaBorrados);
                if (nuevosBorrados.length > 0) {
                    const idsBorrados = new Set(nuevosBorrados.map(it => it.id));
                    window.misAreasHospital = (window.misAreasHospital || []).filter(item => !idsBorrados.has(item.id));
                    window._marcaUltimaLecturaBorrados = Math.max(marcaBorrados, ...nuevosBorrados.map(it => it.fecha || 0));
                    huboCambios = true;
                }
            }
        } catch (errBorrados) {
            console.error("⚠️ No se pudo revisar el documento de borrados:", errBorrados);
        }

        if (huboCambios) {
            _guardarCacheLocal();
            refrescarUIConDatosActuales();
        }
    } catch (err) {
        console.error("❌ Error en sincronización incremental, se intentará una recarga completa:", err);
        await cargarDatos();
    }
}

// =========================================================================
// 📲 MÓDULO DE ESCANEO QR (vinculado a las áreas registradas en SANI)
// =========================================================================

window._codigoQrPendienteEscaneo = null;
let _html5QrInstanciaSani = null;

/** Limpia el texto leído del QR físico y deja solo el código del área.
 *  Misma lógica que la usada en la plataforma 360 del hospital, para que
 *  un mismo QR funcione de forma idéntica en ambos sistemas. */
function limpiarCodigoDesdeQR(textoCrudo) {
    let urlDecodificada;
    try {
        urlDecodificada = decodeURIComponent(textoCrudo);
    } catch (e) {
        urlDecodificada = textoCrudo;
    }
    // Tomar todo lo que está tras la última barra (/ o \)
    const partes = String(urlDecodificada).split(/[/\\]/);
    const archivoConExtension = partes[partes.length - 1];
    // Quitar solo la extensión final (si la tiene)
    return archivoConExtension.replace(/\.[^/.]+$/, "").trim();
}

/** Abre la cámara y comienza a escanear. */
window.activarEscaneoQR = function () {
    const modal = document.getElementById("qr-modal");
    if (!modal) return;
    modal.classList.remove("hidden");

    if (typeof Html5Qrcode === "undefined") {
        mostrarAvisoQR("⚠️ No se pudo cargar el módulo de cámara. Verifica tu conexión a internet e inténtalo de nuevo.");
        modal.classList.add("hidden");
        return;
    }

    _html5QrInstanciaSani = new Html5Qrcode("reader-qr-sani");
    _html5QrInstanciaSani
        .start(
            { facingMode: "environment" },
            { fps: 10, qrbox: 240 },
            (textoDecodificado) => {
                const codigo = limpiarCodigoDesdeQR(textoDecodificado);
                window.cerrarEscaneoQR();
                procesarCodigoEscaneadoQR(codigo);
            },
            () => { /* ignorar frames sin QR detectado */ }
        )
        .catch((err) => {
            console.error("❌ Error al iniciar la cámara:", err);
            mostrarAvisoQR("No se pudo acceder a la cámara. Verifica los permisos del navegador.");
            modal.classList.add("hidden");
        });
};

/** Detiene la cámara y oculta el modal. */
window.cerrarEscaneoQR = function () {
    const modal = document.getElementById("qr-modal");
    if (_html5QrInstanciaSani) {
        _html5QrInstanciaSani
            .stop()
            .then(() => {
                _html5QrInstanciaSani.clear();
                _html5QrInstanciaSani = null;
                modal?.classList.add("hidden");
            })
            .catch(() => {
                _html5QrInstanciaSani = null;
                modal?.classList.add("hidden");
            });
    } else {
        modal?.classList.add("hidden");
    }
};

/** Decide qué hacer con el código leído: muestra el área o insumos según el modo
 *  activo, o propone crearla si no hay ninguna coincidencia. */
function procesarCodigoEscaneadoQR(codigo) {
    if (!codigo) {
        mostrarAvisoQR("No se pudo leer un código válido desde el QR escaneado.");
        return;
    }

    const datos = window.misAreasHospital || [];
    const coincidencia = datos.find(item => normalizarTexto(item.codigo_qr) === normalizarTexto(codigo));

    if (coincidencia) {
        // Ir a modo áreas y mostrar la tarjeta correspondiente
        document.getElementById("tab-seguimiento")?.click();
        document.getElementById("subtab-areas")?.click();

        if (typeof window._seleccionarSugerenciaBusqueda === "function") {
            window._seleccionarSugerenciaBusqueda(
                "area",
                coincidencia.codigo_qr,
                coincidencia.codigo_qr,
                coincidencia.nombre_area || coincidencia.codigo_qr
            );
        }
    } else {
        mostrarConfirmacionCrearAreaQR(codigo);
    }
}

/** Modal propio (no usa confirm() del navegador, que en apps empaquetadas/WebView
 *  suele estar deshabilitado y no muestra nada) para preguntar si se desea crear
 *  una nueva área a partir de un código QR sin coincidencia en Firebase. */
function mostrarConfirmacionCrearAreaQR(codigo) {
    document.getElementById("modal-confirmar-crear-area-qr")?.remove();
    const dk = window._esOscuro !== false;
    const Q = {
        caja:     dk ? "bg-[#141b2b] border-slate-700 text-slate-100" : "bg-white border-slate-200 text-slate-900",
        texto:    dk ? "text-slate-300" : "text-slate-700",
        codigo:   dk ? "bg-slate-950 text-slate-100" : "bg-slate-100 text-slate-900",
        footer:   dk ? "bg-slate-950 border-slate-800" : "bg-slate-50 border-slate-200",
        btnNo:    dk ? "bg-slate-800 border-slate-700 text-slate-300" : "bg-white border-slate-200 text-slate-500",
        scheme:   dk ? "dark" : "light",
    };

    const modalHtml = `
        <div id="modal-confirmar-crear-area-qr" class="fixed inset-0 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center z-[110] p-4" style="color-scheme:${Q.scheme}">
            <div class="${Q.caja} w-full max-w-sm rounded-2xl shadow-2xl border overflow-hidden">
                <div class="bg-[#0a0a0a] text-white p-4 flex items-center gap-2">
                    <i data-lucide="qr-code" class="w-4 h-4 text-lime-400 shrink-0"></i>
                    <h3 class="font-black text-sm uppercase tracking-wide">Área no encontrada</h3>
                </div>
                <div class="p-5 space-y-3 text-xs ${Q.texto}">
                    <p>No se encontró ningún área registrada con el código:</p>
                    <p class="font-mono ${Q.codigo} px-3 py-2 rounded-lg text-center font-bold break-all">${codigo}</p>
                    <p>¿Deseas crear una nueva área y vincularla a este código QR?</p>
                </div>
                <div class="${Q.footer} px-4 py-3 border-t flex justify-end gap-2">
                    <button id="qr-confirmar-no" class="px-4 py-2 rounded-xl ${Q.btnNo} border text-xs font-black uppercase cursor-pointer">Cancelar</button>
                    <button id="qr-confirmar-si" class="px-4 py-2 rounded-xl bg-lime-400 hover:bg-lime-300 text-white text-xs font-black uppercase cursor-pointer">Sí, crear área</button>
                </div>
            </div>
        </div>`;

    document.body.insertAdjacentHTML("beforeend", modalHtml);
    if (window.lucide) window.lucide.createIcons();

    const cerrarConfirmacion = () => document.getElementById("modal-confirmar-crear-area-qr")?.remove();
    document.getElementById("qr-confirmar-no").onclick = cerrarConfirmacion;
    document.getElementById("qr-confirmar-si").onclick = () => {
        cerrarConfirmacion();
        window._codigoQrPendienteEscaneo = codigo;
        window.abrirModalGestionAreas("crear");
    };
}

/** Aviso simple propio de la app (sustituye a alert() por la misma razón que arriba). */
function mostrarAvisoQR(mensaje) {
    document.getElementById("modal-aviso-qr")?.remove();
    const dk = window._esOscuro !== false;
    const caja = dk ? "bg-[#141b2b] border-slate-700 text-slate-100" : "bg-white border-slate-200 text-slate-900";
    const texto = dk ? "text-slate-300" : "text-slate-700";
    const scheme = dk ? "dark" : "light";
    const modalHtml = `
        <div id="modal-aviso-qr" class="fixed inset-0 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center z-[110] p-4" style="color-scheme:${scheme}">
            <div class="${caja} w-full max-w-sm rounded-2xl shadow-2xl border overflow-hidden">
                <div class="p-5 text-xs ${texto} space-y-4">
                    <p>${mensaje}</p>
                    <div class="flex justify-end">
                        <button id="qr-aviso-ok" class="px-4 py-2 rounded-xl bg-slate-900 text-white text-xs font-black uppercase cursor-pointer">Entendido</button>
                    </div>
                </div>
            </div>
        </div>`;
    document.body.insertAdjacentHTML("beforeend", modalHtml);
    document.getElementById("qr-aviso-ok").onclick = () => document.getElementById("modal-aviso-qr")?.remove();
}

// =========================================================================
// 🚀 MÓDULO DE SEGUIMIENTO Y PERSISTENCIA (S.I.A.B - INTEGRADO)
// =========================================================================

// --- 1. LÓGICA DE APERTURA ---
window.ejecutarSeguimientoPorCodigo = (codigo, btnOrigen) => {
    const restaurarBtn = () => {
        if (btnOrigen) {
            btnOrigen.innerHTML = "INSPECCIÓN COMPLETA >";
            btnOrigen.disabled = false;
            btnOrigen.classList.remove("opacity-60");
        }
    };
    iniciarSeguimientoDeArea(codigo, 0, restaurarBtn);
};

window.abrirModalIndividual = (insumoId) => {
    const origenDatos = window.misAreasHospital || [];
    const insumoEncontrado = origenDatos.find(i => i.id === insumoId);
    if (insumoEncontrado) {
        let listaArea = origenDatos.filter(a => normalizarTexto(a.codigo_qr) === normalizarTexto(insumoEncontrado.codigo_qr));
        listaArea.sort((a, b) => a.ubicacion_dentro_area.localeCompare(b.ubicacion_dentro_area));
        const indiceCalculado = listaArea.findIndex(i => i.id === insumoId);
        iniciarSeguimientoDeArea(insumoEncontrado.codigo_qr, indiceCalculado);
    }
};

window.abrirRevisionInsumoIndividual = (insumoId) => {
    const insumo = (window.misAreasHospital || []).find(item => item.id === insumoId);
    if (!insumo) return;

    const modalPrevio = document.getElementById("modal-revision-insumo-individual");
    if (modalPrevio) modalPrevio.remove();

    const valorActual = Number(insumo.porcentaje_actual ?? 100);
    const novedadActual = esNovedadNormal(insumo.novedad_operativa) ? "Normal" : insumo.novedad_operativa;
    const historialModal = obtenerHistorialSeguimiento(insumo);
    const ciclosModal = obtenerCiclosInsumo(insumo, historialModal);
    const dk = window._esOscuro !== false;
    const MR = {
        caja:       dk ? "bg-[#141b2b] border-slate-700" : "bg-white border-slate-200",
        panel:      dk ? "bg-slate-950 border-slate-700" : "bg-slate-50 border-slate-200",
        labelPanel: dk ? "text-slate-300" : "text-slate-700",
        valor:      dk ? "text-slate-100" : "text-slate-900",
        slider:     dk ? "bg-slate-700 accent-lime-400" : "bg-slate-200 accent-slate-900",
        labelSel:   dk ? "text-slate-400" : "text-slate-600",
        select:     dk ? "bg-slate-950 border-slate-700 text-slate-100" : "bg-white border-slate-300 text-slate-900",
        footer:     dk ? "bg-slate-950 border-slate-700" : "bg-slate-50 border-slate-200",
        btnCancelar:dk ? "bg-slate-800 border-slate-700 text-slate-300" : "bg-white border-slate-200 text-slate-500",
        detailBtn:  dk ? "bg-slate-800 text-red-400 hover:bg-slate-700 border border-slate-700"
                        : "bg-slate-100 text-red-700 hover:bg-slate-200",
        detailPanel:dk ? "bg-slate-950 border-slate-700 text-slate-400" : "bg-slate-50 border-slate-100 text-slate-600",
        detailTitle:dk ? "text-slate-200" : "text-slate-900",
        chartPanel: dk ? "bg-slate-950 border-slate-700" : "bg-slate-50 border-slate-100",
    };

    const modalHtml = `
        <div id="modal-revision-insumo-individual" class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
            <div class="${MR.caja} w-full max-w-md max-h-[94vh] rounded-2xl shadow-2xl border overflow-hidden flex flex-col">
                <div class="bg-[#0a0a0a] text-white p-4 relative shrink-0">
                    <button id="cerrar-revision-insumo" class="absolute top-2 right-2 text-white/60 hover:text-white p-2">
                        <i data-lucide="x" class="w-5 h-5"></i>
                    </button>
                    <span class="text-[10px] bg-black text-white font-black px-2 py-0.5 rounded-md border border-neutral-400">${insumo.codigo_qr || "SIN-QR"}</span>
                    <h3 class="font-black text-sm mt-2 pr-8">${insumo.nombre_area || "Area sin nombre"}</h3>
                    <p class="text-xs text-slate-400 mt-1">${window.obtenerTipoInsumoAgrupado(insumo.tipo_insumo)} - ${insumo.ubicacion_dentro_area || "Ubicacion no registrada"}</p>
                </div>
                <div class="p-5 space-y-5 overflow-y-auto flex-1" style="min-height:0">
                    <div class="flex justify-end">
                        <button id="revision-insumo-btn-detalles" onclick="window.toggleDetalleInsumoModal('${insumo.id}')" class="text-[10px] font-black uppercase py-2 px-3 rounded-lg flex items-center justify-center gap-1 transition-colors ${MR.detailBtn}">
                            Detalles <i data-lucide="chevron-down" class="w-3.5 h-3.5" id="revision-insumo-icon-detalles"></i>
                        </button>
                    </div>
                    <div id="revision-insumo-detalle" class="hidden" style="margin-top:-0.5rem">
                        <div class="rounded-xl border p-2.5 space-y-2 ${MR.detailPanel}">
                            <div class="grid gap-1.5 text-[10px] px-1.5 pt-1" style="grid-template-columns:repeat(3,minmax(0,1fr))">
                                <p><span class="font-black block ${MR.detailTitle}">Seguimientos:</span> ${historialModal.length}</p>
                                <p><span class="font-black block ${MR.detailTitle}">Ciclos:</span> ${ciclosModal.ciclos.length}</p>
                                <p><span class="font-black block ${MR.detailTitle}">Promedio ciclo:</span> ${ciclosModal.promedio ? `${ciclosModal.promedio} días` : "Sin datos"}</p>
                            </div>
                            <div class="rounded-xl border ${MR.chartPanel}" style="height:10rem;padding:0.375rem;display:flex;flex-direction:column">
                                <div class="flex justify-end gap-1" style="flex:none">
                                    <button type="button" onclick="window.ajustarZoomGrafica('chart-consumo-insumo-modal-${insumo.id}', -1)" class="p-1 rounded ${MR.detailBtn}" title="Reducir zoom">
                                        <i data-lucide="zoom-out" class="w-3.5 h-3.5"></i>
                                    </button>
                                    <button type="button" onclick="window.ajustarZoomGrafica('chart-consumo-insumo-modal-${insumo.id}', 1)" class="p-1 rounded ${MR.detailBtn}" title="Ampliar zoom">
                                        <i data-lucide="zoom-in" class="w-3.5 h-3.5"></i>
                                    </button>
                                </div>
                                <div class="overflow-x-auto" style="flex:1;min-height:0">
                                    <div id="chart-consumo-insumo-modal-${insumo.id}-scale" data-zoom-level="1" style="height:100%;width:100%">
                                        <canvas id="chart-consumo-insumo-modal-${insumo.id}"></canvas>
                                    </div>
                                </div>
                            </div>
                            <div class="rounded-xl border p-2 ${MR.chartPanel}" style="height:10rem">
                                <canvas id="chart-ciclos-insumo-modal-${insumo.id}"></canvas>
                            </div>
                        </div>
                    </div>
                    <div class="space-y-3 p-4 rounded-xl border ${MR.panel}">
                        <div class="flex justify-between items-center">
                            <label class="text-xs font-bold uppercase ${MR.labelPanel}">Existencia</label>
                            <span id="revision-insumo-valor" class="text-xl font-black ${MR.valor}">${valorActual}%</span>
                        </div>
                        <input type="range" id="revision-insumo-slider" min="0" max="100" step="5" value="${valorActual}" class="w-full h-2 rounded-lg cursor-pointer ${MR.slider}">
                        <div class="flex justify-center">
                            <span id="revision-insumo-badge" class="text-[11px] font-black uppercase px-3 py-1 rounded-full"></span>
                        </div>
                    </div>
                    <div class="space-y-1.5">
                        <label class="block text-xs font-bold uppercase ${MR.labelSel}">Novedad</label>
                        <select id="revision-insumo-novedad" class="w-full border rounded-lg text-xs font-semibold p-2.5 ${MR.select}">
                            <option value="Normal">Ninguna Novedad</option>
                            <option value="Dispensador Averiado">Dispensador Averiado</option>
                            <option value="Área en Mantenimiento">Area en Mantenimiento</option>
                            <option value="Área Cerrada">Area Cerrada</option>
                            <option value="Habitación Aislada">Habitacion Aislada</option>
                        </select>
                    </div>
                </div>
                <div class="${MR.footer} px-4 py-3 border-t flex justify-end gap-2 shrink-0">
                    <button id="cancelar-revision-insumo" class="px-4 py-2 rounded-xl border text-xs font-black uppercase ${MR.btnCancelar}">Cancelar</button>
                    <button id="guardar-revision-insumo" class="px-4 py-2 rounded-xl bg-lime-400 text-white text-xs font-black uppercase">Guardar</button>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML("beforeend", modalHtml);
    if (window.lucide) lucide.createIcons();

    const modal = document.getElementById("modal-revision-insumo-individual");
    const slider = document.getElementById("revision-insumo-slider");
    const valor = document.getElementById("revision-insumo-valor");
    const badge = document.getElementById("revision-insumo-badge");
    const novedad = document.getElementById("revision-insumo-novedad");
    const btnGuardar = document.getElementById("guardar-revision-insumo");

    novedad.innerHTML = `
        <option value="Normal">✅ Ninguna Novedad</option>
        <option value="Dispensador Averiado">🛠️ Dispensador Averiado</option>
        <option value="Área en Mantenimiento">🚧 Área en Mantenimiento</option>
        <option value="Área Cerrada">🔒 Área Cerrada</option>
        <option value="Habitación Aislada">☣️ Habitación Aislada</option>
    `;

    if (novedadActual) {
        const opcionCoincidente = Array.from(novedad.options).find(option => normalizarTexto(option.value) === normalizarTexto(novedadActual));
        if (opcionCoincidente) novedad.value = opcionCoincidente.value;
    }

    const refrescarEstado = () => {
        const estado = window.obtenerEstadoExistencia(Number(slider.value));
        valor.textContent = `${slider.value}%`;
        badge.textContent = estado.texto;
        badge.className = `text-[11px] font-black uppercase px-3 py-1 rounded-full ${estado.badgeCromatico}`;
    };

    refrescarEstado();
    slider.addEventListener("input", refrescarEstado);

    const destruirGraficasModal = () => {
        window.graficosInsumosActivos?.[`consumo-modal-${insumo.id}`]?.destroy?.();
        window.graficosInsumosActivos?.[`ciclos-modal-${insumo.id}`]?.destroy?.();
        if (window.graficosInsumosActivos) {
            delete window.graficosInsumosActivos[`consumo-modal-${insumo.id}`];
            delete window.graficosInsumosActivos[`ciclos-modal-${insumo.id}`];
        }
    };

    document.getElementById("cerrar-revision-insumo").onclick = () => { destruirGraficasModal(); modal.remove(); };
    document.getElementById("cancelar-revision-insumo").onclick = () => { destruirGraficasModal(); modal.remove(); };

    btnGuardar.onclick = async () => {
        btnGuardar.disabled = true;
        btnGuardar.textContent = "Guardando...";
        await actualizarInsumoEnFirestore(insumo.id, slider.value, novedad.value);
        destruirGraficasModal();
        modal.remove();
        if (window.vistaSeguimientoActual === "rutas") window.renderizarVistaRutas();
    };
};

// --- 2. MOTOR DEL MODAL SECUENCIAL ---
async function iniciarSeguimientoDeArea(codigoQr, indiceInicial = 0, onClose = null) {
    const origenDatos = window.misAreasHospital || [];
    let insumosEncontrados = origenDatos.filter(a => normalizarTexto(a.codigo_qr) === normalizarTexto(codigoQr));
    if (insumosEncontrados.length === 0) return;

    insumosEncontrados.sort((a, b) => a.ubicacion_dentro_area.localeCompare(b.ubicacion_dentro_area));
    let indiceActual = indiceInicial;
    let respuestasTemporales = {};

    const modalPrevio = document.getElementById("modal-secuencial-qr");
    if (modalPrevio) modalPrevio.remove();

    const dk = window._esOscuro !== false;
    const MS = {
        caja:        dk ? "bg-[#141b2b] border-slate-700 text-slate-100" : "bg-white border-gray-100 text-slate-900",
        punto:       dk ? "bg-slate-950 border-slate-700" : "bg-slate-50 border-gray-200/60",
        puntoLabel:  dk ? "text-slate-500" : "text-gray-400",
        puntoValor:  dk ? "text-slate-100" : "text-slate-800",
        slider:      dk ? "bg-slate-950 border-slate-700" : "bg-slate-50 border-gray-200",
        sliderLabel: dk ? "text-slate-300" : "text-slate-700",
        sliderValor: dk ? "text-slate-100" : "text-slate-900",
        sliderTrack: dk ? "bg-slate-700 accent-lime-400" : "bg-gray-200 accent-slate-900",
        novedadLabel:dk ? "text-slate-400" : "text-gray-600",
        select:      dk ? "bg-slate-950 border-slate-700" : "bg-white border-gray-300",
        selectColor: dk ? "color:#e2e8f0;background:#0a0a0a" : "color:#0f172a;background:#fff",
        optionColor: dk ? "color:#e2e8f0;background:#0a0a0a" : "color:#0f172a;background:#fff",
        footer:      dk ? "bg-slate-950 border-slate-800" : "bg-gray-50 border-gray-200",
        btnAnterior: dk ? "text-slate-500 hover:text-slate-200" : "text-gray-500 hover:text-slate-900",
        scheme:      dk ? "dark" : "light",
        detailBtn:   dk ? "bg-slate-800 text-red-400 hover:bg-slate-700 border border-slate-700"
                         : "bg-slate-100 text-red-700 hover:bg-slate-200",
        detailPanel: dk ? "bg-slate-950 border-slate-700 text-slate-400" : "bg-slate-50 border-slate-100 text-slate-600",
        detailTitle: dk ? "text-slate-200" : "text-slate-900",
        chartPanel:  dk ? "bg-slate-950 border-slate-700" : "bg-slate-50 border-slate-100",
    };

    const modalHtml = `
        <div id="modal-secuencial-qr" class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 animate-fade-in">
            <div class="${MS.caja} w-full max-w-md max-h-[94vh] rounded-2xl shadow-2xl overflow-hidden border flex flex-col" style="color-scheme:${MS.scheme}">
                <div class="bg-[#0a0a0a] text-white p-4 relative shrink-0">
                    <button id="modal-cerrar-btn" class="absolute top-2 right-2 text-white/50 hover:text-white p-2">
                        <i data-lucide="x" class="w-6 h-6"></i>
                    </button>
                    <div class="flex justify-between items-center pr-10">
                        <span id="modal-piso-badge" class="text-xs bg-black text-white font-black px-2 py-0.5 rounded-md border border-neutral-400"></span>
                        <span id="modal-contador" class="text-xs font-bold text-gray-400 tracking-wider"></span>
                    </div>
                    <h3 id="modal-area-titulo" class="font-black text-base mt-1 uppercase"></h3>
                    <p id="modal-indicaciones" class="text-xs text-gray-400 mt-1 italic"></p>
                </div>
                <div class="p-5 flex-1 space-y-5 overflow-y-auto" style="min-height:0">
                    <div class="${MS.punto} p-4 rounded-xl border">
                        <p class="text-[10px] ${MS.puntoLabel} uppercase font-black">Punto de Control:</p>
                        <p id="modal-sububicacion" class="font-black ${MS.puntoValor} text-sm mt-0.5"></p>
                        <p id="modal-insumo-tipo" class="text-xs text-cyan-700 font-bold underline"></p>
                    </div>
                    <div class="flex justify-end">
                        <button id="modal-btn-detalles" class="text-[10px] font-black uppercase py-2 px-3 rounded-lg flex items-center justify-center gap-1 transition-colors ${MS.detailBtn}">
                            Detalles <i data-lucide="chevron-down" class="w-3.5 h-3.5" id="modal-icon-detalles"></i>
                        </button>
                    </div>
                    <div id="modal-panel-detalles" class="hidden" style="margin-top:-0.5rem"></div>
                    <div id="slider-ux-container" class="space-y-3 p-4 rounded-xl border ${MS.slider}">
                        <div class="flex justify-between items-center">
                            <label class="text-xs font-bold ${MS.sliderLabel} uppercase">Existencia:</label>
                            <span id="slider-valor-display" class="text-xl font-black ${MS.sliderValor}">100%</span>
                        </div>
                        <input type="range" id="modal-slider-ux" min="0" max="100" step="5" value="100" class="w-full h-2 rounded-lg cursor-pointer ${MS.sliderTrack}">
                        <div class="flex justify-center"><span id="slider-badge-descripcion" class="text-[11px] font-black uppercase px-3 py-1 rounded-full"></span></div>
                    </div>
                    <div class="space-y-1.5">
                        <label class="block text-xs font-bold ${MS.novedadLabel} uppercase">Novedad:</label>
                        <select id="modal-novedad-id" class="w-full ${MS.select} border rounded-lg text-xs font-semibold p-2.5" style="color-scheme:${MS.scheme};${MS.selectColor}">
                            <option value="Normal" style="${MS.optionColor}">✅ Ninguna Novedad</option>
                            <option value="Dispensador Averiado" style="${MS.optionColor}">🛠️ Dispensador Averiado</option>
                            <option value="Área en Mantenimiento" style="${MS.optionColor}">🚧 Área en Mantenimiento</option>
                            <option value="Área Cerrada" style="${MS.optionColor}">🔒 Área Cerrada</option>
                            <option value="Habitación Aislada" style="${MS.optionColor}">☣️ Habitación Aislada</option>
                        </select>
                    </div>
                </div>
                <div class="${MS.footer} px-4 py-3 border-t flex justify-between shrink-0">
                    <button id="modal-anterior-btn" class="text-xs ${MS.btnAnterior} font-bold flex items-center gap-1" disabled>Anterior</button>
                    <button id="modal-siguiente-btn" class="bg-cyan-600 text-white text-xs font-bold px-4 py-2 rounded-xl">Siguiente</button>
                    <button id="modal-finalizar-btn" class="bg-slate-800 text-white text-xs font-bold px-3 py-2 rounded-xl">Finalizar</button>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML('beforeend', modalHtml);
    if (window.lucide) lucide.createIcons();

    // DOM Elements
    const elPiso = document.getElementById('modal-piso-badge');
    const elContador = document.getElementById('modal-contador');
    const elTitulo = document.getElementById('modal-area-titulo');
    const elIndicaciones = document.getElementById('modal-indicaciones');
    const elSububicacion = document.getElementById('modal-sububicacion');
    const elInsumo = document.getElementById('modal-insumo-tipo');
    const elNovedad = document.getElementById('modal-novedad-id');
    const sliderUx = document.getElementById('modal-slider-ux');
    
    const sliderValorDisplay = document.getElementById('slider-valor-display');
    const sliderBadgeDesc = document.getElementById('slider-badge-descripcion');
    const sliderContainer = document.getElementById('slider-ux-container');
    const btnAnterior = document.getElementById('modal-anterior-btn');
    const btnSiguiente = document.getElementById('modal-siguiente-btn');
    const btnFinalizar = document.getElementById('modal-finalizar-btn');
    const btnCerrar = document.getElementById('modal-cerrar-btn');
    const btnDetalles = document.getElementById('modal-btn-detalles');
    const panelDetalles = document.getElementById('modal-panel-detalles');
    const iconDetalles = document.getElementById('modal-icon-detalles');

    // Panel "Detalles" (historial de existencia + duración de ciclos) del insumo
    // actualmente mostrado en el modal secuencial. Se reconstruye por completo
    // cada vez que se abre o se cambia de insumo, para que cada punto de control
    // muestre SUS propias gráficas.
    const destruirGraficasDetalleSecuencial = (insumoId) => {
        if (!insumoId || !window.graficosInsumosActivos) return;
        window.graficosInsumosActivos[`consumo-secuencial-${insumoId}`]?.destroy?.();
        window.graficosInsumosActivos[`ciclos-secuencial-${insumoId}`]?.destroy?.();
        delete window.graficosInsumosActivos[`consumo-secuencial-${insumoId}`];
        delete window.graficosInsumosActivos[`ciclos-secuencial-${insumoId}`];
    };

    const colapsarPanelDetalles = () => {
        const insumoPrevio = panelDetalles.dataset.insumoId;
        panelDetalles.classList.add('hidden');
        panelDetalles.innerHTML = '';
        if (iconDetalles) iconDetalles.style.transform = 'rotate(0deg)';
        if (insumoPrevio) destruirGraficasDetalleSecuencial(insumoPrevio);
        delete panelDetalles.dataset.insumoId;
    };

    const expandirPanelDetalles = () => {
        const insumo = insumosEncontrados[indiceActual];
        const historial = obtenerHistorialSeguimiento(insumo);
        const ciclos = obtenerCiclosInsumo(insumo, historial);

        panelDetalles.dataset.insumoId = insumo.id;
        panelDetalles.innerHTML = `
            <div class="rounded-xl border p-2.5 space-y-2 ${MS.detailPanel}">
                <div class="grid gap-1.5 text-[10px] px-1.5 pt-1" style="grid-template-columns:repeat(3,minmax(0,1fr))">
                    <p><span class="font-black block ${MS.detailTitle}">Seguimientos:</span> ${historial.length}</p>
                    <p><span class="font-black block ${MS.detailTitle}">Ciclos:</span> ${ciclos.ciclos.length}</p>
                    <p><span class="font-black block ${MS.detailTitle}">Promedio ciclo:</span> ${ciclos.promedio ? `${ciclos.promedio} días` : "Sin datos"}</p>
                </div>
                <div class="rounded-xl border ${MS.chartPanel}" style="height:10rem;padding:0.375rem;display:flex;flex-direction:column">
                    <div class="flex justify-end gap-1" style="flex:none">
                        <button type="button" onclick="window.ajustarZoomGrafica('chart-consumo-insumo-secuencial-${insumo.id}', -1)" class="p-1 rounded ${MS.detailBtn}" title="Reducir zoom">
                            <i data-lucide="zoom-out" class="w-3.5 h-3.5"></i>
                        </button>
                        <button type="button" onclick="window.ajustarZoomGrafica('chart-consumo-insumo-secuencial-${insumo.id}', 1)" class="p-1 rounded ${MS.detailBtn}" title="Ampliar zoom">
                            <i data-lucide="zoom-in" class="w-3.5 h-3.5"></i>
                        </button>
                    </div>
                    <div class="overflow-x-auto" style="flex:1;min-height:0">
                        <div id="chart-consumo-insumo-secuencial-${insumo.id}-scale" data-zoom-level="1" style="height:100%;width:100%">
                            <canvas id="chart-consumo-insumo-secuencial-${insumo.id}"></canvas>
                        </div>
                    </div>
                </div>
                <div class="rounded-xl border p-2 ${MS.chartPanel}" style="height:10rem">
                    <canvas id="chart-ciclos-insumo-secuencial-${insumo.id}"></canvas>
                </div>
            </div>
        `;
        panelDetalles.classList.remove('hidden');
        if (iconDetalles) iconDetalles.style.transform = 'rotate(180deg)';
        if (window.lucide) window.lucide.createIcons();
        renderizarGraficasInsumo(insumo, 'secuencial-');
    };

    if (btnDetalles) {
        btnDetalles.addEventListener('click', () => {
            if (panelDetalles.classList.contains('hidden')) {
                expandirPanelDetalles();
            } else {
                colapsarPanelDetalles();
            }
        });
    }

    
    // Funciones internas del modal
    const actualizarEstilos = (valor) => {
        sliderValorDisplay.textContent = `${valor}%`;
        const estado = window.obtenerEstadoExistencia(valor);
        sliderBadgeDesc.textContent = estado.texto;
        sliderBadgeDesc.className = `text-[11px] font-black uppercase px-3 py-1 rounded-full ${estado.badgeCromatico}`;
        sliderContainer.style.borderColor = valor < 40 ? '#f97316' : '#e2e8f0';
    };

    const renderizarInsumo = () => {
        colapsarPanelDetalles();
        const insumo = insumosEncontrados[indiceActual];
        elPiso.textContent = `Piso ${insumo.piso}`;
        elContador.textContent = `PUNTO ${indiceActual + 1} DE ${insumosEncontrados.length}`;
        elTitulo.textContent = insumo.nombre_area;
        elIndicaciones.textContent = insumo.indicaciones_area || 'Sin indicaciones.';
        elSububicacion.textContent = insumo.ubicacion_dentro_area;
        elInsumo.textContent = insumo.tipo_insumo;
        
        sliderUx.value = respuestasTemporales[insumo.id]?.porcentaje || insumo.porcentaje_actual;
        elNovedad.value = respuestasTemporales[insumo.id]?.novedad || (esNovedadNormal(insumo.novedad_operativa) ? "Normal" : insumo.novedad_operativa);
        
        actualizarEstilos(sliderUx.value);
        btnAnterior.disabled = (indiceActual === 0);
        btnSiguiente.innerHTML = (indiceActual === insumosEncontrados.length - 1) ? 'Guardar Todo' : 'Siguiente';
    };


    function actualizarEstilosVisualesSlider(valor) {
    const sliderValorDisplay = document.getElementById('slider-valor-display');
    const sliderBadgeDesc = document.getElementById('slider-badge-descripcion');
    
    // 1. Siempre actualizamos el porcentaje
    sliderValorDisplay.textContent = `${valor}%`;
    
    // 2. Calculamos el estado SOLO basado en el valor numérico
    const estado = window.obtenerEstadoExistencia(valor);
    
    // 3. Aplicamos el estado al badge
    sliderBadgeDesc.textContent = estado.texto; // Aquí saldrá "Óptimo", "Bajo", etc.
    sliderBadgeDesc.className = `text-[11px] font-black uppercase px-3 py-1 rounded-full ${estado.badgeCromatico}`;
}
// Escucha del Slider UX para renderizar el color y texto en tiempo real

        if(sliderUx) {

            sliderUx.addEventListener('input', (e) => {

                actualizarEstilosVisualesSlider(e.target.value);

            });

        } 
    
    btnSiguiente.addEventListener('click', async () => {
    // --- INICIO CORRECCIÓN ---
    // 0. Bloquear botón para evitar clics múltiples
    const btn = document.getElementById('modal-siguiente-btn');
    btn.disabled = true;
    btn.textContent = "Guardando...";
    // --- FIN CORRECCIÓN ---

    const insumoActual = insumosEncontrados[indiceActual];
    
    // 1. Guardamos el insumo actual ANTES de avanzar
    const valActual = document.getElementById('modal-slider-ux').value;
    const novActual = document.getElementById('modal-novedad-id').value;
    
    // Solo el ÚLTIMO guardado de la ronda hace la sincronización real con Firestore
    // (trae de vuelta lo confirmado por el servidor + revisa borrados de otros
    // dispositivos). Los pasos intermedios se actualizan en memoria con los mismos
    // valores ya guardados — 0 lecturas extra por cada "Siguiente" — ver el comentario
    // de actualizarInsumoEnFirestore().
    const esUltimoDeLaRonda = indiceActual >= insumosEncontrados.length - 1;
    await actualizarInsumoEnFirestore(insumoActual.id, valActual, novActual, esUltimoDeLaRonda);
    
    // 2. Si hay más insumos, avanzamos; si no, finalizamos
    if (indiceActual < insumosEncontrados.length - 1) {
        indiceActual++;
        renderizarInsumo();
        // --- INICIO CORRECCIÓN ---
        // Reactivar botón al avanzar
        btn.disabled = false;
        btn.textContent = "Siguiente";
        // --- FIN CORRECCIÓN ---
    } else {
        colapsarPanelDetalles();
        document.getElementById('modal-secuencial-qr').remove();
        // NOTA: no se vuelve a llamar cargarDatos() aquí — actualizarInsumoEnFirestore()
        // ya refresca window.misAreasHospital y la UI internamente. Llamarlo de nuevo
        // duplicaba una lectura completa de la colección (¡1500 lecturas extra por guardado!).
        onClose?.();
        alert("✅ Reporte guardado y tarjetas actualizadas.");
    }
});

    btnAnterior.addEventListener('click', () => { indiceActual--; renderizarInsumo(); });
    btnCerrar.addEventListener('click', () => { colapsarPanelDetalles(); document.getElementById('modal-secuencial-qr').remove(); onClose?.(); });
    // Y el nuevo botón finalizar:
   if (btnFinalizar) {
    btnFinalizar.addEventListener('click', async () => {
        // --- INICIO CORRECCIÓN ---
        // Deshabilitar botón para evitar múltiples envíos
        btnFinalizar.disabled = true;
        btnFinalizar.textContent = "Guardando...";
        // --- FIN CORRECCIÓN ---

        const insumoActual = insumosEncontrados[indiceActual];
        const valActual = document.getElementById('modal-slider-ux').value;
        const novActual = document.getElementById('modal-novedad-id').value;
        
        await actualizarInsumoEnFirestore(insumoActual.id, valActual, novActual);
        
        // NOTA: no se vuelve a llamar cargarDatos() aquí — actualizarInsumoEnFirestore()
        // ya refresca window.misAreasHospital y la UI internamente. Llamarlo de nuevo
        // duplicaba una lectura completa de la colección (¡1500 lecturas extra por guardado!).
        onClose?.();
        document.getElementById('modal-secuencial-qr').remove();
        colapsarPanelDetalles();
        alert("✅ Reporte guardado hasta el punto actual.");
    });
}
    
    renderizarInsumo();
}

// ════════════════════════════════════════════════════════════════
//  REGISTRO PERMANENTE DE ALERTAS (para el botón "Registro")
//  Se guarda en un campo nuevo dentro de cada documento de insumo
//  (`registro_alertas`), NO en una colección nueva. Cada evento queda
//  archivado automáticamente apenas se detecta, de forma totalmente
//  independiente al estatus operativo (_alerta_estatus) que maneja
//  Pausar/Resolver — eso sigue funcionando exactamente igual.
// ════════════════════════════════════════════════════════════════

/** Construye una entrada nueva para registro_alertas */
function _crearEntradaRegistroAlerta(tipo, item, extra = {}) {
    const ahora = new Date();
    const iso = ahora.toISOString();
    return {
        tipo, // "Critica" | "Averia" | "Anormal" | "Restriccion"
        fecha_generada_iso: iso,
        fecha_generada: ahora.toLocaleDateString('es-CO'),
        hora_generada: ahora.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false }),
        fecha_resuelta_iso: extra.instantaneo ? iso : null,
        codigo_qr: item.codigo_qr || "",
        nombre_area: item.nombre_area || "",
        piso: item.piso || "",
        gfh: item.gfh || "",
        ubicacion_dentro_area: item.ubicacion_dentro_area || "",
        tipo_insumo: item.tipo_insumo || "",
        porcentaje: extra.porcentaje ?? null,
        caida_pct: extra.caida_pct ?? null,
        novedad: extra.novedad || "",
        estatus: extra.instantaneo ? "Registrada" : "Pendiente"
    };
}

/** Lee, abre/cierra eventos y guarda registro_alertas de un insumo.
 *  Se ejecuta SIEMPRE en segundo plano (fire-and-forget) y nunca puede
 *  romper el guardado principal de porcentaje/novedad — ese ya quedó
 *  confirmado en Firestore antes de que esta función se invoque. */
async function _registrarEventosAlertaEnFirestore(docId, eventos) {
    if (!Array.isArray(eventos) || eventos.length === 0) return;
    try {
        const docRef = doc(db, "areas_hospital", docId);
        const snap = await getDoc(docRef);
        const datosActuales = snap.exists() ? snap.data() : {};
        let registro = Array.isArray(datosActuales.registro_alertas) ? [...datosActuales.registro_alertas] : [];

        eventos.forEach(ev => {
            if (ev.accion === "cerrar") {
                for (let i = registro.length - 1; i >= 0; i--) {
                    if (registro[i].tipo === ev.tipo && !registro[i].fecha_resuelta_iso) {
                        const ahora = new Date();
                        registro[i] = { ...registro[i], fecha_resuelta_iso: ahora.toISOString(), estatus: "Resuelta" };
                        break;
                    }
                }
            } else if (ev.extra?.instantaneo) {
                registro.push(_crearEntradaRegistroAlerta(ev.tipo, ev.item, ev.extra || {}));
            } else {
                const yaAbierta = registro.some(r => r.tipo === ev.tipo && !r.fecha_resuelta_iso);
                if (!yaAbierta) registro.push(_crearEntradaRegistroAlerta(ev.tipo, ev.item, ev.extra || {}));
            }
        });

        await updateDoc(docRef, { registro_alertas: registro });
    } catch (err) {
        // Nunca debe afectar el flujo principal de guardado de datos
        console.error("❌ Error registrando evento de alerta (no afecta el guardado principal):", err);
    }
}
window.obtenerCiclosInsumo = obtenerCiclosInsumo;
window.obtenerHistorialSeguimiento = obtenerHistorialSeguimiento;

/** Aplica en memoria (window.misAreasHospital) los mismos cambios que ya se confirmaron
 *  en Firestore, sin volver a leer nada — 0 lecturas. Se usa cuando actualizarInsumoEnFirestore
 *  se llama con sincronizar=false (ver comentario en esa función). `ultima_actualizacion` se
 *  guarda como Date local aproximada (no como Timestamp de servidor); por eso esta ruta NUNCA
 *  actualiza window._marcaUltimaSincronizacion — la sincronización real que sí ocurra después
 *  (ver caller) es la que deja esa marca en el valor correcto según el servidor. */
function _aplicarCambiosLocalesSinFirestore(cambiosLocales) {
    if (!Array.isArray(cambiosLocales) || cambiosLocales.length === 0) return;
    const porId = new Map((window.misAreasHospital || []).map(item => [item.id, item]));
    cambiosLocales.forEach(({ id, cambios, entradaHistorial }) => {
        const item = porId.get(id);
        if (!item) return;
        const actualizado = { ...item, ...cambios };
        if (entradaHistorial) {
            actualizado.historial_seguimientos = [...(item.historial_seguimientos || []), entradaHistorial];
        }
        porId.set(id, actualizado);
    });
    window.misAreasHospital = Array.from(porId.values());
    refrescarUIConDatosActuales();
}

/**
 * @param {boolean} sincronizar - Por defecto `true`: al terminar, hace sincronizarIncremental()
 *   (1-2 lecturas extra) para traer de vuelta el dato confirmado por el servidor y quedar al día
 *   con otros dispositivos. Pásalo en `false` para guardados EN SERIE dentro de una misma ronda
 *   (ej. "Inspección Completa" avanzando insumo por insumo con "Siguiente") — ahí no hace falta
 *   releer Firestore en cada paso porque ya sabemos exactamente qué se guardó: se actualiza
 *   window.misAreasHospital localmente con esos mismos valores (0 lecturas) y basta con
 *   sincronizar UNA sola vez al cerrar la ronda completa (ver iniciarSeguimientoDeArea).
 */
async function actualizarInsumoEnFirestore(docId, nuevoPorcentaje, nuevaNovedad, sincronizar = true) {
    const areaActual = window.misAreasHospital.find(a => a.id === docId);
    
    // --- 🔐 VALIDACIÓN DE SEGURIDAD OPERATIVA ---
    const novedadActual = String(areaActual?.novedad_operativa || "").trim().toLowerCase();
    const estaBloqueada = novedadActual.includes("aislada") || 
                          novedadActual.includes("mantenimiento") || 
                          novedadActual.includes("averiado") || 
                          novedadActual.includes("cerrada");

    if (estaBloqueada && !esNovedadNormal(nuevaNovedad)) {
        alert(`❌ ACCIÓN BLOQUEADA: El área está marcada como "${areaActual.novedad_operativa}" y no permite nuevos registros de consumo.`);
        return;
    }

    // ── Detección de eventos para el Registro permanente (no afecta el guardado principal) ──
    const eventosRegistro = [];
    try {
        const pctAnterior = Number(areaActual?.porcentaje_actual ?? NaN);
        const pctNuevo = Number(nuevoPorcentaje);
        const novedadNuevaNorm = String(nuevaNovedad || "").trim().toLowerCase();
        const esAveriaNueva = novedadNuevaNorm.includes("averiado");
        const esAveriaAnterior = novedadActual.includes("averiado");
        const esRestrictivaNueva = novedadNuevaNorm.includes("aislada") || novedadNuevaNorm.includes("mantenimiento") || novedadNuevaNorm.includes("cerrada");
        const esRestrictivaAnterior = novedadActual.includes("aislada") || novedadActual.includes("mantenimiento") || novedadActual.includes("cerrada");

        if (areaActual && !Number.isNaN(pctNuevo)) {
            // Crítica: existencia <= 5%
            const eraCritica = !Number.isNaN(pctAnterior) && pctAnterior <= 5;
            const esCritica  = pctNuevo <= 5;
            if (esCritica && !eraCritica) {
                eventosRegistro.push({ tipo: "Critica", accion: "abrir", item: areaActual, extra: { porcentaje: pctNuevo, novedad: `Insumo al ${pctNuevo}% — Abastecimiento urgente` } });
            } else if (!esCritica && eraCritica) {
                eventosRegistro.push({ tipo: "Critica", accion: "cerrar" });
            }

            // Advertencia — Consumo anormal (caída >= 40% en < 24h, con ciclo promedio >= 4 días)
            if (!Number.isNaN(pctAnterior)) {
                const caida = pctAnterior - pctNuevo;
                const fechaAnterior = areaActual.ultima_actualizacion
                    ? (areaActual.ultima_actualizacion.seconds ? new Date(areaActual.ultima_actualizacion.seconds * 1000) : new Date(areaActual.ultima_actualizacion))
                    : null;
                const horasTranscurridas = fechaAnterior ? Math.abs(new Date() - fechaAnterior) / 3600000 : Infinity;
                const { promedio: cicloPromedio } = obtenerCiclosInsumo(areaActual, obtenerHistorialSeguimiento(areaActual));
                if (caida >= 40 && horasTranscurridas <= 24 && cicloPromedio >= 4) {
                    eventosRegistro.push({ tipo: "Anormal", accion: "abrir", item: areaActual, extra: { porcentaje: pctNuevo, caida_pct: Math.round(caida), novedad: "Consumo anormal detectado", instantaneo: true } });
                }
            }
        }

        // Advertencia — Dispensador averiado
        if (esAveriaNueva && !esAveriaAnterior) {
            eventosRegistro.push({ tipo: "Averia", accion: "abrir", item: areaActual || {}, extra: { novedad: nuevaNovedad } });
        } else if (!esAveriaNueva && esAveriaAnterior) {
            eventosRegistro.push({ tipo: "Averia", accion: "cerrar" });
        }

        // Informativa — Restricción de acceso (aislada / mantenimiento / cerrada)
        if (esRestrictivaNueva && !esRestrictivaAnterior) {
            eventosRegistro.push({ tipo: "Restriccion", accion: "abrir", item: areaActual || {}, extra: { novedad: nuevaNovedad } });
        } else if (!esRestrictivaNueva && esRestrictivaAnterior) {
            eventosRegistro.push({ tipo: "Restriccion", accion: "cerrar" });
        }
    } catch (errDeteccion) {
        console.error("❌ Error detectando eventos de registro (no afecta el guardado principal):", errDeteccion);
    }

    // Cambios ya confirmados para aplicar localmente si sincronizar=false (ver más abajo)
    const cambiosLocales = [];

    try {
        const codigoQrZona = areaActual?.codigo_qr;
        
        const esNuevoBloqueoMacro = (nuevaNovedad.toLowerCase().includes("mantenimiento") && !nuevaNovedad.toLowerCase().includes("dispensador")) || 
                                    nuevaNovedad.toLowerCase().includes("cerrada") || 
                                    nuevaNovedad.toLowerCase().includes("aislada");

        const veniaDeBloqueoMacro = novedadActual.includes("mantenimiento") || 
                                    novedadActual.includes("cerrada") || 
                                    novedadActual.includes("aislada");

        const insumosDeLaMismaZona = (window.misAreasHospital || []).filter(a => a.codigo_qr === codigoQrZona);

        // 🔥 CASO 1: BLOQUEO MACRO
        if (esNuevoBloqueoMacro) {
            const batch = writeBatch(db);
            const ahoraHijo = new Date();
            const stampHijo = serverTimestamp();

            insumosDeLaMismaZona.forEach((insumo) => {
                const docRefHijo = doc(db, "areas_hospital", insumo.id);
                let pctHijo = insumo.id === docId ? Number(nuevoPorcentaje) : insumo.porcentaje_actual;
                
                batch.update(docRefHijo, { 
                    porcentaje_actual: pctHijo, 
                    estado_alerta: nuevaNovedad, 
                    ultima_actualizacion: stampHijo, 
                    historial_seguimientos: arrayUnion({
                        fecha: ahoraHijo.toLocaleDateString('es-CO'),
                        hora: ahoraHijo.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false }),
                        fecha_iso: ahoraHijo.toISOString(),
                        porcentaje_actual: pctHijo,
                        estado_alerta: nuevaNovedad,
                        novedad: nuevaNovedad
                    }),
                    novedad_operativa: nuevaNovedad
                });
                cambiosLocales.push({
                    id: insumo.id,
                    cambios: { porcentaje_actual: pctHijo, estado_alerta: nuevaNovedad, novedad_operativa: nuevaNovedad, ultima_actualizacion: ahoraHijo },
                    entradaHistorial: { fecha: ahoraHijo.toLocaleDateString('es-CO'), hora: ahoraHijo.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false }), fecha_iso: ahoraHijo.toISOString(), porcentaje_actual: pctHijo, estado_alerta: nuevaNovedad, novedad: nuevaNovedad },
                });
            });
            await batch.commit();
        }
        // 🔥 CASO 2: LIBERACIÓN DE BLOQUEO MACRO
        else if (esNovedadNormal(nuevaNovedad) && veniaDeBloqueoMacro) {
            const batch = writeBatch(db);
            const ahoraHijo = new Date();
            
            insumosDeLaMismaZona.forEach((insumo) => {
                const docRefHijo = doc(db, "areas_hospital", insumo.id);
                let pctHijo = insumo.id === docId ? Number(nuevoPorcentaje) : insumo.porcentaje_actual;
                let estadoAlertaLimpio = window.obtenerEstadoAlerta(pctHijo).texto;

                batch.update(docRefHijo, { 
                    porcentaje_actual: pctHijo, 
                    estado_alerta: estadoAlertaLimpio, 
                    ultima_actualizacion: serverTimestamp(), 
                    historial_seguimientos: arrayUnion({
                        fecha: ahoraHijo.toLocaleDateString('es-CO'),
                        hora: ahoraHijo.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false }),
                        fecha_iso: ahoraHijo.toISOString(),
                        porcentaje_actual: pctHijo,
                        estado_alerta: estadoAlertaLimpio,
                        novedad: "Normal"
                    }),
                    novedad_operativa: "Normal"
                });
                cambiosLocales.push({
                    id: insumo.id,
                    cambios: { porcentaje_actual: pctHijo, estado_alerta: estadoAlertaLimpio, novedad_operativa: "Normal", ultima_actualizacion: ahoraHijo },
                    entradaHistorial: { fecha: ahoraHijo.toLocaleDateString('es-CO'), hora: ahoraHijo.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false }), fecha_iso: ahoraHijo.toISOString(), porcentaje_actual: pctHijo, estado_alerta: estadoAlertaLimpio, novedad: "Normal" },
                });
            });
            await batch.commit();
        } 
        // 🔥 CASO 3: ACTUALIZACIÓN INDIVIDUAL
        else {
            const docRef = doc(db, "areas_hospital", docId); 
            const estadoCalculado = window.obtenerEstadoAlerta(Number(nuevoPorcentaje));
            let estadoAlertaFinal = esNovedadNormal(nuevaNovedad) ? estadoCalculado.texto : nuevaNovedad;
            const ahora = new Date();

            await updateDoc(docRef, { 
                porcentaje_actual: Number(nuevoPorcentaje), 
                estado_alerta: estadoAlertaFinal, 
                ultima_actualizacion: serverTimestamp(), 
                historial_seguimientos: arrayUnion({
                    fecha: ahora.toLocaleDateString('es-CO'),
                    hora: ahora.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false }),
                    fecha_iso: ahora.toISOString(),
                    porcentaje_actual: Number(nuevoPorcentaje),
                    estado_alerta: estadoAlertaFinal,
                    novedad: nuevaNovedad
                }),
                novedad_operativa: esNovedadNormal(nuevaNovedad) ? "Normal" : nuevaNovedad
            });
            cambiosLocales.push({
                id: docId,
                cambios: { porcentaje_actual: Number(nuevoPorcentaje), estado_alerta: estadoAlertaFinal, novedad_operativa: esNovedadNormal(nuevaNovedad) ? "Normal" : nuevaNovedad, ultima_actualizacion: ahora },
                entradaHistorial: { fecha: ahora.toLocaleDateString('es-CO'), hora: ahora.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false }), fecha_iso: ahora.toISOString(), porcentaje_actual: Number(nuevoPorcentaje), estado_alerta: estadoAlertaFinal, novedad: nuevaNovedad },
            });
        }

        // Guarda el Registro permanente de alertas (segundo plano, no bloquea ni afecta el guardado ya confirmado arriba)
        _registrarEventosAlertaEnFirestore(docId, eventosRegistro);

        if (sincronizar) {
            // Refresco de datos: incremental (solo lee lo que cambió), no los 1500 completos.
            await sincronizarIncremental();
        } else {
            // Guardado EN SERIE (ver doc de la función): 0 lecturas — se actualiza
            // window.misAreasHospital con los mismos valores ya confirmados en Firestore.
            _aplicarCambiosLocalesSinFirestore(cambiosLocales);
        }
        console.log("✅ Operación completada y UI refrescada.");
    } catch (err) {
        console.error("❌ Error en actualización:", err); 
    }
}


window.addEventListener('datosActualizados', (e) => {
    console.log("🔄 Evento detectado: Refrescando UI...");
    // Solo renderizar tarjetas si estamos en seguimiento
    if (window._vistaActual !== "notificaciones" && typeof window.filtrarYRenderizar === "function") {
        window.filtrarYRenderizar();
    }
    // Siempre actualizar el panel de alertas
    if (typeof window.actualizarPanelAlertas === "function") {
        window.actualizarPanelAlertas(e.detail);
    }
});

// ════════════════════════════════════════════════════════════════
//  SUGERENCIAS BUSCADOR PRINCIPAL (Áreas y Rutas)
// ════════════════════════════════════════════════════════════════

function construirSugerenciasBusqueda(termino) {
    const caja = document.getElementById("sugerencias-busqueda-principal");
    if (!caja) return;

    const terminoNorm = normalizarTexto(termino || "");

    // Sin texto → ocultar
    if (!terminoNorm) {
        caja.classList.add("hidden");
        caja.innerHTML = "";
        return;
    }

    const datos = window.misAreasHospital || [];
    // Fuente de verdad real: la clase que la app pone en <body> al cambiar de modo.
    // (window._esOscuro puede quedar desincronizada; el body.classList no).
    const dk = !document.body.classList.contains("modo-claro");
    caja.style.background   = dk ? "#141b2b" : "#ffffff";
    caja.style.borderColor  = dk ? "#334155" : "#e2e8f0";
    const S = {
        item:  dk ? "hover:bg-slate-800 border-slate-800" : "hover:bg-slate-50 border-slate-100",
        texto: dk ? "text-slate-100" : "text-slate-900",
        sub:   dk ? "text-slate-500" : "text-slate-400",
    };

    let candidatos = [];

    // Sugerir por código QR y nombre de área (deduplicado por área)
    const areasVistas = new Set();
    candidatos = datos
        .filter(item => {
            const campos = [
                item.codigo_qr,
                item.nombre_area,
                item.gfh,
                String(item.piso || ""),
            ].map(normalizarTexto).join(" ");
            return campos.includes(terminoNorm);
        })
        .filter(item => {
            const key = item.codigo_qr || item.nombre_area;
            if (areasVistas.has(key)) return false;
            areasVistas.add(key);
            return true;
        })
        .slice(0, 8);

    if (candidatos.length === 0) {
        caja.innerHTML = `<div class="p-3 text-xs font-bold ${dk ? "text-slate-500" : "text-slate-400"} text-center">Sin resultados para "${termino}"</div>`;
        caja.classList.remove("hidden");
        return;
    }

    caja.innerHTML = candidatos.map(item => `
        <button type="button"
            onclick="window._seleccionarSugerenciaBusqueda('area','${item.codigo_qr}','${item.codigo_qr}','${(item.nombre_area||"").replace(/'/g,String.fromCharCode(39))}')"
            class="w-full text-left px-4 py-2.5 ${S.item} border-b last:border-b-0 transition-colors">
            <div class="flex items-center gap-2">
                <span class="bg-slate-900 text-white text-[10px] font-black px-1.5 py-0.5 rounded-md shrink-0">${item.codigo_qr || "SIN-QR"}</span>
                <span class="text-xs font-black ${S.texto} truncate">${item.nombre_area || "Área sin nombre"}</span>
            </div>
            <p class="text-[10px] ${S.sub} font-semibold uppercase mt-0.5 truncate">Piso ${item.piso} · ${item.gfh}</p>
        </button>`).join("");

    caja.classList.remove("hidden");
}

// Selección de sugerencia — filtra por id exacto (insumos) o por código QR (áreas)
window._sugerenciaSeleccionada = null;

window._seleccionarSugerenciaBusqueda = (modo, idOQr, codigoQr, labelVisible) => {
    const input = document.getElementById("input-busqueda-inteligente");
    const caja  = document.getElementById("sugerencias-busqueda-principal");

    window._sugerenciaSeleccionada = { modo, idOQr, codigoQr };

    if (input) input.value = modo === "insumo"
        ? labelVisible + " — " + codigoQr
        : codigoQr + " — " + labelVisible;

    caja?.classList.add("hidden");
    window.filtrarYRenderizar();
};


function ocultarSugerenciasBusqueda() {
    document.getElementById("sugerencias-busqueda-principal")?.classList.add("hidden");
}

document.addEventListener("DOMContentLoaded", () => {
    // Arranque: si hay caché local vigente (misma pestaña/dispositivo, guardada
    // hace menos de VIGENCIA_CACHE_LOCAL_MS), se pinta la UI al instante con
    // esos datos (0 lecturas) y luego se sincroniza de forma incremental
    // (unas pocas lecturas) para ponerse al día. Si no hay caché útil, se hace
    // la única carga completa necesaria (1500 lecturas) y queda guardada para
    // la próxima apertura. Ver _intentarArranqueInicial(): solo se ejecuta
    // cuando ESTO y la sesión de Firebase Auth ya están listos (lo que pase
    // último), para no intentar leer Firestore antes de tener sesión válida.
    _domListoParaArranque = true;
    _intentarArranqueInicial();

    // ════════════════════════════════════════════════════════════════
    // 🔄 SINCRONIZACIÓN PERIÓDICA (reemplaza a un listener en tiempo real)
    // Cada cierto tiempo la app se pone al día con lo que hayan guardado
    // otros dispositivos, SIN usar onSnapshot (que dispararía una lectura
    // hacia todos los conectados por cada cambio de cualquiera — carísimo
    // con 1500 insumos y varios dispositivos a la vez).
    //
    // La mayoría de los ciclos usan sincronizarIncremental(): solo lee los
    // documentos cambiados desde la última vez (normalmente unas pocas
    // lecturas, no 1500), incluyendo borrados vía el documento
    // "eliminados_recientes". Aun así, cada N ciclos se hace una recarga
    // COMPLETA como red de seguridad ante cualquier caso no contemplado
    // (por ejemplo, si el documento de borrados se llegara a perder).
    // ════════════════════════════════════════════════════════════════
    const INTERVALO_SINCRONIZACION_MS = 2 * 60 * 1000; // 2 minutos (incremental, económico)
    const CICLOS_ENTRE_RECARGA_COMPLETA = 720;          // ≈ cada 24 horas, solo como red de seguridad
    let _sincronizandoAhora = false;
    let _cicloSincronizacion = 0;

    function hayModalAbierto() {
        return !!(
            document.getElementById("modal-secuencial-qr") ||
            document.getElementById("modal-gestion-areas") ||
            document.getElementById("modal-confirmar-crear-area-qr") ||
            document.getElementById("modal-confirmar-eliminar-insumo") ||
            !document.getElementById("qr-modal")?.classList.contains("hidden")
        );
    }

    async function sincronizarSiCorresponde(forzarCompleta = false) {
        if (_sincronizandoAhora) return; // evita solapar dos refrescos
        if (document.visibilityState !== "visible") return; // no gastar cuota en pestañas ocultas
        if (hayModalAbierto()) return; // no interrumpir a alguien editando/guardando
        _sincronizandoAhora = true;
        try {
            _cicloSincronizacion++;
            const tocaRecargaCompleta = forzarCompleta || (_cicloSincronizacion % CICLOS_ENTRE_RECARGA_COMPLETA === 0);
            if (tocaRecargaCompleta) {
                await cargarDatos();
            } else {
                await sincronizarIncremental();
            }
            window._ultimaSincronizacion = Date.now();
        } finally {
            _sincronizandoAhora = false;
        }
    }

    window._ultimaSincronizacion = Date.now();
    window._timerSincronizacion = setInterval(() => sincronizarSiCorresponde(false), INTERVALO_SINCRONIZACION_MS);

    // Si el usuario vuelve a la pestaña tras estar ausente un buen rato,
    // sincroniza de una vez (completa si estuvo ausente mucho tiempo, para
    // no arrastrar eliminaciones perdidas; incremental si fue una ausencia corta).
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
            const transcurrido = Date.now() - (window._ultimaSincronizacion || 0);
            if (transcurrido > INTERVALO_SINCRONIZACION_MS * CICLOS_ENTRE_RECARGA_COMPLETA) {
                sincronizarSiCorresponde(true);
            } else if (transcurrido > INTERVALO_SINCRONIZACION_MS) {
                sincronizarSiCorresponde(false);
            }
        }
    });

    // Forzar visibilidad correcta desde el inicio según el modo por defecto (areas)
    aplicarVisibilidadFiltros(window.vistaSeguimientoActual || "areas");

    // IDs de tus filtros
    const filtros = ["filtro-piso", "filtro-gfh", "filtro-insumo", "filtro-estado", "filtro-novedad", "filtro-ciclos", "filtro-agrupar", "filtro-orden"];
    const inputBusquedaPrincipal = document.getElementById("input-busqueda-inteligente");
    
    filtros.forEach(id => {
        document.getElementById(id)?.addEventListener("change", window.filtrarYRenderizar);
    });

    // Sugerencias: instantáneas (solo filtran array en memoria, no tocan el DOM)
    // Re-render: con debounce 280ms para no re-pintar en cada tecla
    const filtrarConDebounce = debounce(() => window.filtrarYRenderizar(), 280);

    inputBusquedaPrincipal?.addEventListener("input", (e) => {
        // Al escribir de nuevo, limpiar la sugerencia seleccionada
        window._sugerenciaSeleccionada = null;
        // Sugerencias inmediatas — operación ligera
        construirSugerenciasBusqueda(e.target.value);
        // Re-render diferido — operación pesada
        filtrarConDebounce();
    });

    inputBusquedaPrincipal?.addEventListener("focus", (e) => {
        if (e.target.value) construirSugerenciasBusqueda(e.target.value);
    });

    inputBusquedaPrincipal?.addEventListener("keydown", (e) => {
        if (e.key === "Escape") { ocultarSugerenciasBusqueda(); e.target.blur(); }
        if (e.key === "Enter")  { ocultarSugerenciasBusqueda(); }
    });

    // Cerrar sugerencias al clicar fuera
    document.addEventListener("click", (e) => {
        const input = document.getElementById("input-busqueda-inteligente");
        const caja  = document.getElementById("sugerencias-busqueda-principal");
        if (input && caja && !input.contains(e.target) && !caja.contains(e.target)) {
            caja.classList.add("hidden");
        }
    });
    document.getElementById("switch-modo-vista")?.addEventListener("change", () => {
        setTimeout(() => actualizarControlesSeguimiento(window.vistaSeguimientoActual), 0);
    });

    // Nota: el listener del botón "restablecer filtros" (btn-reset-filtros) vive en index.html
    // con lógica condicional por vista activa. No se duplica aquí.
});

// ════════════════════════════════════════════════════════════════
//  MÓDULO: GESTIÓN DE ÁREAS (Crear / Añadir Insumo / Registrar Ciclo)
// ════════════════════════════════════════════════════════════════

function normalizarTextoGestion(texto) {
    if (!texto) return "";
    return String(texto).trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

const GFH_OPCIONES = [
    "ALMACENES Y DEPOSITOS",
    "SERVICIOS DE APOYO A LAS ACTIVIDADES DE DIAGNOSTICO",
    "APOYO MEDICO",
    "ARCHIVO CLINICO",
    "SERVICIOS DE APOYO A LAS ACTIVIDADES DE TRATAMIENTO",
    "CAPACITACION, DOCENCIA E INVESTIGACION",
    "CENTRAL DE EQUIPOS Y ESTERILIZACION",
    "CIRUGIA",
    "COCINA Y CAFETERIA",
    "CONSULTA EXTERNA",
    "CUIDADOS ESPECIALES (INCLUYE INTENSIVOS, INTERMEDIOS Y BASICOS)",
    "DIRECCION Y ADMINISTRACION",
    "ENDOSCOPIAS",
    "ESTACIONAMIENTO Y AREAS EXTERIORES",
    "FARMACIA",
    "HOSPITALIZACION",
    "SERVICIOS GENERALES",
    "URGENCIAS"
];

// ── Buscador de área en modal (pestaña Añadir Insumo) ──
// ── Buscador inteligente de área (genérico, reutilizable con un prefijo de ids: "ai", "rc", "el") ──
window.buscarAreaModal = (termino, prefijo) => {
    const dropdown = document.getElementById(`${prefijo}-area-dropdown`);
    const hidden   = document.getElementById(`${prefijo}-area-select`);
    const info     = document.getElementById(`${prefijo}-area-info`);
    if (!dropdown) return;

    const norm = normalizarTexto(termino || "");
    const areas = obtenerAreasUnicas();
    const dk = window._esOscuro !== false;
    const S = {
        item:  dk ? "hover:bg-lime-950 border-slate-800" : "hover:bg-lime-50 border-slate-100",
        texto: dk ? "text-slate-100" : "text-slate-900",
        sub:   dk ? "text-slate-500" : "text-slate-400",
        sinResultados: dk ? "text-slate-500" : "text-slate-400",
    };

    // Si el campo está vacío, mostrar todas las áreas (útil al hacer foco); si no, filtrar
    const coincidentes = (norm ? areas.filter(a =>
        normalizarTexto(a.codigo_qr).includes(norm) ||
        normalizarTexto(a.nombre_area).includes(norm) ||
        normalizarTexto(a.gfh || "").includes(norm) ||
        String(a.piso).includes(norm)
    ) : areas).slice(0, 10);

    // Si lo que hay escrito ya no coincide con el área previamente seleccionada, limpiar la selección
    if (hidden && hidden.value) {
        const seleccionActual = areas.find(a => a.codigo_qr === hidden.value);
        const inputActual = document.getElementById(`${prefijo}-area-input`)?.value || "";
        if (!seleccionActual || inputActual !== `${seleccionActual.codigo_qr} — ${seleccionActual.nombre_area}`) {
            hidden.value = "";
            if (info) info.textContent = "";
        }
    }

    if (coincidentes.length === 0) {
        dropdown.innerHTML = `<div class="p-3 text-[11px] ${S.sinResultados} text-center font-bold">Sin resultados para "${termino}"</div>`;
        dropdown.classList.remove("hidden");
        return;
    }

    dropdown.innerHTML = coincidentes.map(a => `
        <button type="button"
            onclick="window.seleccionarAreaModal('${a.codigo_qr}','${a.nombre_area.replace(/'/g,"\'")}',${a.piso},'${a.gfh.replace(/'/g,"\'")}',${a.insumos.length},'${prefijo}')"
            class="w-full text-left px-3 py-2.5 ${S.item} border-b last:border-0 transition-colors">
            <div class="flex items-center gap-2">
                <span class="bg-slate-900 text-white text-[10px] font-black px-1.5 py-0.5 rounded-md shrink-0">${a.codigo_qr}</span>
                <span class="text-xs font-black ${S.texto} truncate">${a.nombre_area}</span>
            </div>
            <p class="text-[10px] ${S.sub} font-semibold uppercase mt-0.5">Piso ${a.piso} · ${a.gfh} · ${a.insumos.length} insumo(s)</p>
        </button>`).join("");
    dropdown.classList.remove("hidden");
};

window.seleccionarAreaModal = (codigoQr, nombre, piso, gfh, numInsumos, prefijo) => {
    const input    = document.getElementById(`${prefijo}-area-input`);
    const hidden   = document.getElementById(`${prefijo}-area-select`);
    const dropdown = document.getElementById(`${prefijo}-area-dropdown`);
    const info     = document.getElementById(`${prefijo}-area-info`);
    if (input)    input.value   = `${codigoQr} — ${nombre}`;
    if (hidden)   hidden.value  = codigoQr;
    if (dropdown) dropdown.classList.add("hidden");
    if (info)     info.textContent = `Piso ${piso} · ${gfh} · ${numInsumos} insumo(s) ya registrados`;

    // Disparar la actualización del select de insumos correspondiente, si aplica
    if (prefijo === "rc" && typeof window._actualizarInsumosCiclo === "function") window._actualizarInsumosCiclo(codigoQr);
    if (prefijo === "el" && typeof window._actualizarInsumosEliminar === "function") window._actualizarInsumosEliminar(codigoQr);
};

// ── Buscador de ubicación interna con sugerencias de la BD ──
window.buscarUbicacionEnModal = (termino) => {
    const dropdown = document.getElementById("ai-ubicacion-dropdown");
    const codigoQr = document.getElementById("ai-area-select")?.value;
    if (!dropdown) return;

    const norm = normalizarTexto(termino || "");
    const datos = window.misAreasHospital || [];

    // Recopilar todas las ubicaciones únicas (filtrando por área si ya hay una seleccionada)
    const ubicsSet = new Set();
    datos.forEach(item => {
        if (!item.ubicacion_dentro_area) return;
        // Si ya se seleccionó un área, mostrar solo ubicaciones de esa área
        // Si no, mostrar todas
        if (codigoQr && item.codigo_qr !== codigoQr) return;
        ubicsSet.add(item.ubicacion_dentro_area.trim().toUpperCase());
    });

    let ubics = [...ubicsSet].sort();

    // Filtrar por lo que se está escribiendo
    if (norm) {
        ubics = ubics.filter(u => normalizarTexto(u).includes(norm));
    }

    if (ubics.length === 0) {
        dropdown.classList.add("hidden");
        return;
    }

    dropdown.innerHTML = ubics.slice(0, 10).map(u => {
        const dk = window._esOscuro !== false;
        const itemClase = dk ? "hover:bg-lime-950 border-slate-800 text-slate-300" : "hover:bg-lime-50 border-slate-100 text-slate-700";
        return `
        <button type="button"
            onclick="window.seleccionarUbicacionEnModal('${u.replace(/'/g,"\'")}')"
            class="w-full text-left px-3 py-2.5 ${itemClase} border-b last:border-0 transition-colors text-xs font-bold uppercase tracking-wide">
            <i data-lucide="map-pin" class="w-3 h-3 inline text-slate-400 mr-1.5 -mt-0.5"></i>${u}
        </button>`;
    }).join("");
    dropdown.classList.remove("hidden");
    if (window.lucide) window.lucide.createIcons();
};

window.seleccionarUbicacionEnModal = (ubicacion) => {
    const input    = document.getElementById("ai-ubicacion");
    const dropdown = document.getElementById("ai-ubicacion-dropdown");
    if (input)    input.value = ubicacion;
    if (dropdown) dropdown.classList.add("hidden");
};

/** Genera el HTML completo del modal de gestión con 3 pestañas */
function construirModalGestionAreas() {
    const existente = document.getElementById("modal-gestion-areas");
    if (existente) existente.remove();

    const dk = window._esOscuro !== false;
    const M = {
        caja:        dk ? "bg-[#141b2b] border-slate-700 text-slate-100" : "bg-white border-gray-100 text-slate-900",
        tabsBar:     dk ? "border-slate-800 bg-slate-950"                : "border-gray-200 bg-gray-50",
        banner:      dk ? "bg-lime-950 border-lime-800 text-lime-300"    : "bg-lime-50 border-lime-300 text-lime-800",
        bannerCode:  dk ? "bg-slate-950 border-lime-800"                 : "bg-white border-lime-300",
        panel:       dk ? "bg-slate-950 border-slate-700"                : "bg-slate-50 border-slate-200",
        label:       dk ? "text-slate-300" : "text-slate-700",
        input:       dk ? "bg-slate-950 border-slate-700 text-slate-100" : "bg-white border-slate-300 text-slate-800",
        inputDisabled: dk ? "bg-slate-900 border-slate-700 text-slate-500" : "bg-slate-100 border-slate-300 text-slate-500",
        nota:        dk ? "text-slate-500" : "text-slate-400",
        tituloSeccion: dk ? "text-slate-100" : "text-slate-900",
        btnAgregarUbic: dk ? "bg-lime-950 text-lime-400 hover:bg-lime-900 border-lime-800" : "bg-lime-50 text-lime-700 hover:bg-lime-100 border-lime-200",
        dropdown:    dk ? "bg-[#141b2b] border-slate-700" : "bg-white border-slate-200",
        chkPanel:    dk ? "bg-slate-950 border-slate-700 text-slate-300" : "bg-slate-50 border-slate-300 text-slate-700",
        chkHover:    dk ? "hover:text-slate-100" : "hover:text-slate-900",
        infoSky:     dk ? "bg-sky-950 border-sky-800 text-sky-300"   : "bg-sky-50 border-sky-200 text-sky-800",
        infoRed:     dk ? "bg-red-950 border-red-800 text-red-300"  : "bg-red-50 border-red-200 text-red-800",
        historial:   dk ? "bg-slate-950 border-slate-700"           : "bg-slate-50 border-slate-200",
        historialTit:dk ? "text-slate-500" : "text-slate-500",
        promedio:    dk ? "text-lime-400 border-slate-700" : "text-lime-700 border-slate-200",
        detalle:     dk ? "bg-slate-950 border-slate-700 text-slate-400" : "bg-slate-50 border-slate-200 text-slate-600",
        footer:      dk ? "bg-slate-950 border-slate-800" : "bg-slate-50 border-slate-200",
        btnCancelar: dk ? "bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-300" : "bg-white hover:bg-slate-100 border-slate-300 text-slate-700",
        colorScheme: dk ? "dark" : "light",
    };

    const modalHtml = `
    <div id="modal-gestion-areas" class="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-[60] p-4" style="color-scheme:${M.colorScheme}">
        <div class="${M.caja} w-full max-w-2xl max-h-[92vh] rounded-2xl shadow-2xl overflow-hidden border flex flex-col">

            <!-- Header -->
            <div class="bg-[#0a0a0a] text-white px-6 py-4 relative shrink-0">
                <button id="btn-cerrar-modal-gestion" class="absolute top-3 right-3 text-white/50 hover:text-white p-1.5 rounded-lg hover:bg-white/10 transition-colors cursor-pointer">
                    <i data-lucide="x" class="w-5 h-5"></i>
                </button>
                <h3 class="font-black text-base tracking-tight uppercase pr-10">Gestión de Áreas e Insumos</h3>
                <p class="text-xs text-gray-400 mt-0.5">Crear áreas, añadir insumos o registrar ciclos de consumo</p>
            </div>

            <!-- Tabs -->
            <div class="flex border-b ${M.tabsBar} shrink-0 overflow-x-auto">
                <button data-tab-gestion="crear" class="tab-gestion-btn flex-1 px-4 py-3 text-[11px] font-black uppercase tracking-wider whitespace-nowrap transition-colors cursor-pointer border-b-2">
                    <i data-lucide="plus-square" class="w-3.5 h-3.5 inline -mt-0.5 mr-1"></i> Nueva Área
                </button>
                <button data-tab-gestion="insumo" class="tab-gestion-btn flex-1 px-4 py-3 text-[11px] font-black uppercase tracking-wider whitespace-nowrap transition-colors cursor-pointer border-b-2">
                    <i data-lucide="package-plus" class="w-3.5 h-3.5 inline -mt-0.5 mr-1"></i> Añadir Insumo
                </button>
                <button data-tab-gestion="ciclo" class="tab-gestion-btn flex-1 px-4 py-3 text-[11px] font-black uppercase tracking-wider whitespace-nowrap transition-colors cursor-pointer border-b-2">
                    <i data-lucide="repeat" class="w-3.5 h-3.5 inline -mt-0.5 mr-1"></i> Registrar Ciclo
                </button>
                <button data-tab-gestion="eliminar" class="tab-gestion-btn flex-1 px-4 py-3 text-[11px] font-black uppercase tracking-wider whitespace-nowrap transition-colors cursor-pointer border-b-2">
                    <i data-lucide="trash-2" class="w-3.5 h-3.5 inline -mt-0.5 mr-1"></i> Eliminar Insumo
                </button>
            </div>

            <!-- Body scrollable -->
            <div class="flex-1 overflow-y-auto">

                <!-- ═══ PESTAÑA 1: CREAR NUEVA ÁREA ═══ -->
                <form id="form-crear-area" class="p-6 space-y-5 text-xs">
                    <div id="ga-banner-qr-pendiente" class="hidden ${M.banner} border rounded-xl p-3 flex items-center gap-2 text-[11px] font-bold">
                        <i data-lucide="qr-code" class="w-4 h-4 shrink-0"></i>
                        <span>Esta área se vinculará al código QR escaneado: <span id="ga-banner-qr-codigo" class="font-mono ${M.bannerCode} px-2 py-0.5 rounded-md border"></span></span>
                    </div>
                    <div class="${M.panel} p-4 rounded-xl border grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div class="col-span-full">
                            <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Código de Área (QR)</label>
                            <input type="text" id="ga-codigo-area" placeholder="Ej: QR-4821" required
                                class="w-full ${M.input} border rounded-lg px-3 py-2 font-mono font-bold focus:border-lime-500 focus:ring-1 focus:ring-lime-500 outline-none uppercase">
                            <p id="ga-codigo-area-nota" class="text-[10px] ${M.nota} mt-1.5">Escribe el código exacto que está impreso en el QR físico de esta zona o confírmalo en los planos de la edificación.</p>
                        </div>
                        <div class="col-span-full">
                            <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Nombre del Área / Zona</label>
                            <input type="text" id="ga-nombre-area" placeholder="Ej: URGENCIAS ADULTOS, CONSULTA EXTERNA" required
                                class="w-full ${M.input} border rounded-lg px-3 py-2 font-medium focus:border-lime-500 focus:ring-1 focus:ring-lime-500 outline-none transition-all uppercase">
                        </div>
                        <div>
                            <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Piso / Nivel</label>
                            <select id="ga-piso" required class="w-full ${M.input} border rounded-lg px-3 py-2 font-medium focus:border-lime-500 outline-none">
                                <option value="">Selecciona un piso...</option>
                                <option value="1">Piso 1</option><option value="2">Piso 2</option>
                                <option value="3">Piso 3</option><option value="4">Piso 4</option>
                                <option value="5">Piso 5</option><option value="6">Piso 6</option>
                            </select>
                        </div>
                        <div>
                            <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">GFH</label>
                            <select id="ga-gfh" required class="w-full ${M.input} border rounded-lg px-3 py-2 font-medium focus:border-lime-500 outline-none">
                                <option value="">Selecciona GFH...</option>
                                ${GFH_OPCIONES.map(g => `<option value="${g}">${g}</option>`).join("")}
                            </select>
                        </div>
                    </div>

                    <div class="space-y-3">
                        <div class="flex justify-between items-center">
                            <h4 class="font-black ${M.tituloSeccion} uppercase tracking-wider text-[11px]">📍 Puntos de Control e Insumos</h4>
                            <button type="button" id="ga-btn-clonar" class="${M.btnAgregarUbic} font-bold px-3 py-1.5 rounded-lg border flex items-center gap-1 cursor-pointer">
                                <i data-lucide="plus-circle" class="w-3.5 h-3.5"></i> Agregar ubicación
                            </button>
                        </div>
                        <div id="ga-contenedor-ubicaciones" class="space-y-3"></div>
                    </div>

                    <div>
                        <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Observaciones de Acceso (Opcional)</label>
                        <textarea id="ga-indicaciones" rows="2" placeholder="Ej: Ingreso por pasillo norte..." class="w-full ${M.input} border rounded-lg px-3 py-2 font-medium focus:border-lime-500 outline-none resize-none"></textarea>
                    </div>
                </form>

                <!-- ═══ PESTAÑA 2: AÑADIR INSUMO A ÁREA EXISTENTE ═══ -->
                <form id="form-anadir-insumo" class="hidden p-6 space-y-5 text-xs">
                    <!-- Buscador inteligente de área -->
                    <div>
                        <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Seleccionar Área Existente</label>
                        <div class="relative">
                            <i data-lucide="search" class="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 w-3.5 h-3.5 pointer-events-none"></i>
                            <input type="text" id="ai-area-input"
                                placeholder="Buscar por código o nombre de área..."
                                autocomplete="off"
                                class="w-full pl-9 pr-3 py-2 ${M.input} border rounded-lg font-medium focus:border-lime-500 focus:ring-1 focus:ring-lime-500 outline-none uppercase"
                                oninput="window.buscarAreaModal(this.value,'ai')"
                                onfocus="window.buscarAreaModal(this.value,'ai')"
                                onkeydown="if(event.key==='Escape'){document.getElementById('ai-area-dropdown')?.classList.add('hidden');this.blur();}">
                            <input type="hidden" id="ai-area-select">
                            <div id="ai-area-dropdown"
                                class="hidden absolute left-0 right-0 top-full mt-1 ${M.dropdown} border rounded-xl shadow-2xl z-50 max-h-52 overflow-y-auto"></div>
                        </div>
                        <p id="ai-area-info" class="text-[10px] ${M.nota} mt-1.5 italic"></p>
                    </div>

                    <!-- Buscador de ubicación interna con sugerencias de la BD -->
                    <div>
                        <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Ubicación Interna del Insumo</label>
                        <div class="relative">
                            <i data-lucide="map-pin" class="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 w-3.5 h-3.5 pointer-events-none"></i>
                            <input type="text" id="ai-ubicacion"
                                placeholder="Ej: BAÑO HOMBRES, CUBÍCULO 2, PASILLO NORTE"
                                autocomplete="off" required
                                class="w-full pl-9 pr-3 py-2 ${M.input} border rounded-lg font-medium focus:border-lime-500 focus:ring-1 focus:ring-lime-500 outline-none uppercase"
                                oninput="window.buscarUbicacionEnModal(this.value)"
                                onfocus="window.buscarUbicacionEnModal(this.value)"
                                onkeydown="if(event.key==='Escape'){document.getElementById('ai-ubicacion-dropdown')?.classList.add('hidden');this.blur();}">
                            <div id="ai-ubicacion-dropdown"
                                class="hidden absolute left-0 right-0 top-full mt-1 ${M.dropdown} border rounded-xl shadow-2xl z-50 max-h-48 overflow-y-auto"></div>
                        </div>
                        <p class="text-[10px] ${M.nota} mt-1">Las sugerencias muestran ubicaciones ya registradas en la base de datos.</p>
                    </div>

                    <div>
                        <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Tipo de Insumo</label>
                        <div class="${M.chkPanel} border rounded-lg p-3 space-y-2 font-medium">
                            <label class="flex items-center gap-2 cursor-pointer ${M.chkHover}">
                                <input type="checkbox" value="Papel higienico" class="ai-chk-insumo rounded-sm text-lime-600 focus:ring-lime-500 border-slate-300 w-3.5 h-3.5">
                                Papel higiénico
                            </label>
                            <label class="flex items-center gap-2 cursor-pointer ${M.chkHover}">
                                <input type="checkbox" value="Toallas de manos" class="ai-chk-insumo rounded-sm text-lime-600 focus:ring-lime-500 border-slate-300 w-3.5 h-3.5">
                                Toallas de manos
                            </label>
                            <label class="flex items-center gap-2 cursor-pointer ${M.chkHover}">
                                <input type="checkbox" value="Jabon de manos" class="ai-chk-insumo rounded-sm text-lime-600 focus:ring-lime-500 border-slate-300 w-3.5 h-3.5">
                                Jabón de manos
                            </label>
                        </div>
                        <p class="text-[10px] ${M.nota} mt-1.5">Puedes marcar varios — se creará un registro independiente por cada uno.</p>
                    </div>

                    <div>
                        <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Existencia Inicial (%)</label>
                        <input type="number" id="ai-porcentaje" min="0" max="100" value="100" required
                            class="w-full ${M.input} border rounded-lg px-3 py-2 font-medium focus:border-lime-500 outline-none">
                    </div>
                </form>

                <!-- ═══ PESTAÑA 3: REGISTRAR CICLO DE CONSUMO ═══ -->
                <form id="form-registrar-ciclo" class="hidden p-6 space-y-5 text-xs">
                    <div class="${M.infoSky} border rounded-xl p-3 text-[11px] leading-relaxed">
                        <i data-lucide="info" class="w-3.5 h-3.5 inline -mt-0.5 mr-1"></i>
                        Registra cuánto duró un insumo desde que se reemplazó hasta agotarse. Cada registro se apila como un nuevo ciclo y alimenta el promedio de duración en la gráfica de Insumos.
                    </div>

                    <div>
                        <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Seleccionar Área</label>
                        <div class="relative">
                            <i data-lucide="search" class="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 w-3.5 h-3.5 pointer-events-none"></i>
                            <input type="text" id="rc-area-input"
                                placeholder="Buscar por código o nombre de área..."
                                autocomplete="off" required
                                class="w-full pl-9 pr-3 py-2 ${M.input} border rounded-lg font-medium focus:border-lime-500 focus:ring-1 focus:ring-lime-500 outline-none uppercase"
                                oninput="window.buscarAreaModal(this.value,'rc')"
                                onfocus="window.buscarAreaModal(this.value,'rc')"
                                onkeydown="if(event.key==='Escape'){document.getElementById('rc-area-dropdown')?.classList.add('hidden');this.blur();}">
                            <input type="hidden" id="rc-area-select">
                            <div id="rc-area-dropdown"
                                class="hidden absolute left-0 right-0 top-full mt-1 ${M.dropdown} border rounded-xl shadow-2xl z-50 max-h-52 overflow-y-auto"></div>
                        </div>
                        <p id="rc-area-info" class="text-[10px] ${M.nota} mt-1.5 italic"></p>
                    </div>

                    <div>
                        <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Seleccionar Insumo Específico</label>
                        <select id="rc-insumo-select" required disabled class="w-full ${M.inputDisabled} border rounded-lg px-3 py-2 font-medium outline-none">
                            <option value="">Primero selecciona un área...</option>
                        </select>
                    </div>

                    <div id="rc-historial-ciclos" class="hidden ${M.historial} border rounded-xl p-3">
                        <p class="text-[10px] font-black ${M.historialTit} uppercase tracking-widest mb-2">Ciclos ya registrados</p>
                        <div id="rc-lista-ciclos" class="space-y-1.5"></div>
                        <p id="rc-promedio-actual" class="text-[11px] font-bold ${M.promedio} mt-2 pt-2 border-t"></p>
                    </div>

                    <div>
                        <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Duración del Ciclo (días) <span class="normal-case font-semibold ${M.nota}">— opcional</span></label>
                        <input type="number" id="rc-dias" min="0.1" step="0.1" placeholder="Ej: 5"
                            class="w-full ${M.input} border rounded-lg px-3 py-2 font-medium focus:border-lime-500 outline-none">
                        <p class="text-[10px] ${M.nota} mt-1.5">Registra cuánto duró un insumo desde que se reemplazó hasta agotarse. Cada registro se apila como un nuevo ciclo y alimenta el promedio de duración en la gráfica de Insumos.</p>
                    </div>

                    <div>
                        <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Fecha Último Reemplazo de Insumo <span class="normal-case font-semibold ${M.nota}">— opcional</span></label>
                        <input type="date" id="rc-fecha" class="w-full ${M.input} border rounded-lg px-3 py-2 font-medium focus:border-lime-500 outline-none" style="color-scheme:${M.colorScheme}">
                        <p class="text-[10px] ${M.nota} mt-1.5">Se registra como un seguimiento del insumo al 100% en esa fecha (aunque sea una fecha pasada) y queda reflejado en la gráfica de historial de existencia del insumo.</p>
                    </div>

                    <p class="text-[10px] ${M.nota} italic">Puedes completar uno de los dos campos, ambos, o ninguno adicional — cada uno se registra por separado.</p>
                </form>

                <!-- ═══ PESTAÑA 4: ELIMINAR INSUMO ═══ -->
                <form id="form-eliminar-insumo" class="hidden p-6 space-y-5 text-xs">
                    <div class="${M.infoRed} border rounded-xl p-3 text-[11px] leading-relaxed">
                        <i data-lucide="alert-triangle" class="w-3.5 h-3.5 inline -mt-0.5 mr-1"></i>
                        Esta acción elimina el registro del insumo de forma permanente de la base de datos. Úsala solo cuando un insumo sea retirado permanentemente del área o se haya creado por error.
                    </div>

                    <div>
                        <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Seleccionar Área</label>
                        <div class="relative">
                            <i data-lucide="search" class="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 w-3.5 h-3.5 pointer-events-none"></i>
                            <input type="text" id="el-area-input"
                                placeholder="Buscar por código o nombre de área..."
                                autocomplete="off" required
                                class="w-full pl-9 pr-3 py-2 ${M.input} border rounded-lg font-medium focus:border-lime-500 focus:ring-1 focus:ring-lime-500 outline-none uppercase"
                                oninput="window.buscarAreaModal(this.value,'el')"
                                onfocus="window.buscarAreaModal(this.value,'el')"
                                onkeydown="if(event.key==='Escape'){document.getElementById('el-area-dropdown')?.classList.add('hidden');this.blur();}">
                            <input type="hidden" id="el-area-select">
                            <div id="el-area-dropdown"
                                class="hidden absolute left-0 right-0 top-full mt-1 ${M.dropdown} border rounded-xl shadow-2xl z-50 max-h-52 overflow-y-auto"></div>
                        </div>
                        <p id="el-area-info" class="text-[10px] ${M.nota} mt-1.5 italic"></p>
                    </div>

                    <div>
                        <label class="block font-bold ${M.label} uppercase tracking-wider mb-1.5">Seleccionar Insumo Específico</label>
                        <select id="el-insumo-select" required disabled class="w-full ${M.inputDisabled} border rounded-lg px-3 py-2 font-medium outline-none">
                            <option value="">Primero selecciona un área...</option>
                        </select>
                    </div>

                    <div id="el-insumo-detalle" class="hidden ${M.detalle} border rounded-xl p-3 text-[11px] space-y-1"></div>
                </form>

            </div>

            <!-- Footer -->
            <div class="${M.footer} px-6 py-4 border-t flex justify-end items-center gap-3 shrink-0">
                <button type="button" id="btn-cancelar-modal-gestion" class="px-4 py-2 ${M.btnCancelar} border rounded-xl font-bold transition-colors cursor-pointer">
                    Cancelar
                </button>
                <button type="button" id="btn-guardar-modal-gestion" class="px-5 py-2 bg-lime-500 hover:bg-lime-600 text-white font-black rounded-xl shadow-sm transition-colors cursor-pointer flex items-center gap-1.5">
                    <i data-lucide="save" class="w-4 h-4"></i> <span id="btn-guardar-texto">Guardar Área</span>
                </button>
            </div>
        </div>
    </div>`;

    document.body.insertAdjacentHTML("beforeend", modalHtml);
    if (window.lucide) window.lucide.createIcons();
}


let gaContadorUbicaciones = 0;

/** Crea una tarjeta clonable de ubicación interna para el formulario "Nueva Área" */
function crearTarjetaUbicacionGestion() {
    gaContadorUbicaciones++;
    const idUnico = gaContadorUbicaciones;
    const contenedor = document.getElementById("ga-contenedor-ubicaciones");
    if (!contenedor) return;

    const dk = window._esOscuro !== false;
    const G = {
        caja:   dk ? "bg-[#141b2b] border-slate-700" : "bg-white border-slate-200",
        label:  dk ? "text-slate-400" : "text-slate-600",
        input:  dk ? "bg-slate-950 border-slate-700 text-slate-100 focus:bg-slate-900" : "bg-slate-50 border-slate-300 text-slate-800 focus:bg-white",
        chkPanel: dk ? "bg-slate-950 border-slate-700 text-slate-300" : "bg-slate-50 border-slate-300 text-slate-700",
        chkHover: dk ? "hover:text-slate-100" : "hover:text-slate-900",
        btnEliminarHover: dk ? "hover:bg-slate-800" : "hover:bg-slate-50",
    };

    const tarjetaHtml = `
        <div class="ga-tarjeta-ubicacion ${G.caja} border rounded-xl p-4 shadow-sm relative space-y-3 border-l-4 border-l-lime-500" data-index="${idUnico}">
            ${idUnico > 1 ? `
                <button type="button" class="absolute top-3 right-3 text-slate-400 hover:text-red-500 p-1 rounded-md ${G.btnEliminarHover} cursor-pointer ga-btn-eliminar">
                    <i data-lucide="trash-2" class="w-4 h-4"></i>
                </button>` : ""}
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                    <label class="block font-bold ${G.label} uppercase tracking-wider mb-1">Punto Específico / Ubicación Interna</label>
                    <input type="text" class="ga-input-sububicacion w-full ${G.input} border rounded-md px-2.5 py-1.5 font-semibold outline-none focus:border-lime-500 uppercase" placeholder="Ej: BAÑO HOMBRES, CUBÍCULO 1" required>
                </div>
                <div>
                    <label class="block font-bold ${G.label} uppercase tracking-wider mb-1">Insumos en este Punto</label>
                    <div class="${G.chkPanel} border rounded-md p-2 space-y-1.5 font-medium">
                        <label class="flex items-center gap-2 cursor-pointer ${G.chkHover}">
                            <input type="checkbox" value="Papel higienico" class="ga-chk-insumo rounded-sm text-lime-600 focus:ring-lime-500 border-slate-300 w-3.5 h-3.5" checked>
                            Papel higiénico
                        </label>
                        <label class="flex items-center gap-2 cursor-pointer ${G.chkHover}">
                            <input type="checkbox" value="Toallas de manos" class="ga-chk-insumo rounded-sm text-lime-600 focus:ring-lime-500 border-slate-300 w-3.5 h-3.5" checked>
                            Toallas de manos
                        </label>
                        <label class="flex items-center gap-2 cursor-pointer ${G.chkHover}">
                            <input type="checkbox" value="Jabon de manos" class="ga-chk-insumo rounded-sm text-lime-600 focus:ring-lime-500 border-slate-300 w-3.5 h-3.5" checked>
                            Jabón de manos
                        </label>
                    </div>
                </div>
            </div>
        </div>`;

    contenedor.insertAdjacentHTML("beforeend", tarjetaHtml);
    if (window.lucide) window.lucide.createIcons();

    if (idUnico > 1) {
        const tarjeta = contenedor.querySelector(`[data-index="${idUnico}"]`);
        tarjeta?.querySelector(".ga-btn-eliminar")?.addEventListener("click", () => tarjeta.remove());
    }
}

/** Devuelve la lista de áreas únicas (por codigo_qr) para poblar los selects */
function obtenerAreasUnicas() {
    const datos = window.misAreasHospital || [];
    const mapa = {};
    datos.forEach(item => {
        if (!mapa[item.codigo_qr]) {
            mapa[item.codigo_qr] = {
                codigo_qr: item.codigo_qr,
                nombre_area: item.nombre_area,
                piso: item.piso,
                gfh: item.gfh,
                insumos: []
            };
        }
        mapa[item.codigo_qr].insumos.push(item);
    });
    return Object.values(mapa).sort((a, b) => (a.nombre_area || "").localeCompare(b.nombre_area || ""));
}

function poblarSelectsDeAreas() {
    // Los selectores de área de "Añadir Insumo", "Registrar Ciclo" y "Eliminar Insumo"
    // ahora son buscadores inteligentes (ai-/rc-/el-area-input) — no requieren poblar un <select>.
}

/** Cambia entre las 4 pestañas del modal */
function activarPestanaGestion(tab) {
    const tabs = ["crear", "insumo", "ciclo", "eliminar"];
    const forms = { crear: "form-crear-area", insumo: "form-anadir-insumo", ciclo: "form-registrar-ciclo", eliminar: "form-eliminar-insumo" };
    const textos = { crear: "Guardar Área", insumo: "Añadir Insumo", ciclo: "Registrar Ciclo", eliminar: "Eliminar Insumo" };

    const dk = window._esOscuro !== false;
    tabs.forEach(t => {
        const btn = document.querySelector(`[data-tab-gestion="${t}"]`);
        const form = document.getElementById(forms[t]);
        if (btn) {
            btn.className = t === tab
                ? `tab-gestion-btn flex-1 px-4 py-3 text-[11px] font-black uppercase tracking-wider whitespace-nowrap transition-colors cursor-pointer border-b-2 border-lime-500 ${dk ? "text-lime-400 bg-slate-950" : "text-lime-700 bg-white"}`
                : `tab-gestion-btn flex-1 px-4 py-3 text-[11px] font-black uppercase tracking-wider whitespace-nowrap transition-colors cursor-pointer border-b-2 border-transparent ${dk ? "text-slate-500 hover:text-slate-300" : "text-slate-400 hover:text-slate-600"}`;
        }
        if (form) form.classList.toggle("hidden", t !== tab);
    });

    const btnTexto = document.getElementById("btn-guardar-texto");
    if (btnTexto) btnTexto.textContent = textos[tab];

    // El botón del footer cambia a rojo (acción destructiva) en la pestaña Eliminar
    const btnGuardar = document.getElementById("btn-guardar-modal-gestion");
    const iconoGuardar = btnGuardar?.querySelector("[data-lucide]");
    if (btnGuardar) {
        btnGuardar.className = tab === "eliminar"
            ? "px-5 py-2 bg-red-500 hover:bg-red-600 text-white font-black rounded-xl shadow-sm transition-colors cursor-pointer flex items-center gap-1.5"
            : "px-5 py-2 bg-lime-500 hover:bg-lime-600 text-white font-black rounded-xl shadow-sm transition-colors cursor-pointer flex items-center gap-1.5";
    }
    if (iconoGuardar) {
        iconoGuardar.setAttribute("data-lucide", tab === "eliminar" ? "trash-2" : "save");
        if (window.lucide) window.lucide.createIcons();
    }

    // ── Cada pestaña es independiente: el botón del footer es un único
    // elemento compartido por las 4 pestañas, así que su estado disabled/
    // opacidad debe recalcularse SIEMPRE al cambiar de pestaña. Sin esto,
    // el bloqueo de "Nueva Área" (mientras no hay un código QR válido)
    // se quedaba pegado al pasar a "Añadir Insumo" / "Registrar Ciclo" /
    // "Eliminar Insumo", aunque esas pestañas no dependan de ese código. ──
    if (btnGuardar) {
        if (tab === "crear") {
            const inputCodigo = document.getElementById("ga-codigo-area");
            const termino = (inputCodigo?.value || "").trim().toUpperCase();
            const esValido = !!termino && typeof window.esCodigoQrValido === "function" && window.esCodigoQrValido(termino);
            const yaRegistrada = esValido && obtenerAreasUnicas().some(a => a.codigo_qr.toUpperCase() === termino);
            const debeBloquear = !window._codigoQrPendienteEscaneo && (!esValido || yaRegistrada);
            btnGuardar.disabled = debeBloquear;
            btnGuardar.style.opacity = debeBloquear ? "0.35" : "";
        } else {
            // "Añadir Insumo", "Registrar Ciclo" y "Eliminar Insumo" validan sus propios
            // campos al hacer clic (con alertas) — no dependen del código QR de "Nueva Área".
            btnGuardar.disabled = false;
            btnGuardar.style.opacity = "";
        }
    }

    window._tabGestionActiva = tab;
}

/** Abre el modal de gestión completo */
// ── LISTA MAESTRA DE CÓDIGOS QR VÁLIDOS DEL HOSPITAL ──
const CODIGOS_QR_VALIDOS = new Set(["C-1.1_01","C-1.1_02","C-1.1-01","C-1.1-06","C-1.1-09","C-1.1-10","C-1.1-11","C-1.1-12","C-1.1-13","C-1.1-14","C-1.1-15","C-1.1-16","C-2.1.1_01","C-2.1.1_02","C-2.1.1_03","C-2.1.1_04","C-2.1.1_05","C-2.1.1_06","C-2.1.1_07","C-2.1.1_08","C-2.1.1_09","C-2.1.1-01","C-2.1.1-01_01","C-2.1.1-01_02","C-2.1.1-01_03","C-2.1.1-01_04","C-2.1.1-01_05","C-2.1.1-01_06","C-2.1.1-02","C-2.1.1-03","C-2.1.1-04","C-2.1.1-05","C-2.1.1-06","C-2.1.1-07","C-2.1.1-08","C-2.1.1-09_01","C-2.1.1-09_02","C-2.1.1-09_03","C-2.1.1-10_01","C-2.1.1-10_02","C-2.1.1-10_03","C-2.1.1-11_01","C-2.1.1-11_02","C-2.1.1-11_03","C-2.1.1-12_01","C-2.1.1-12_02","C-2.1.1-12_03","C-2.1.1-13","C-2.1.1-14","C-2.1.1-15_01","C-2.1.1-15_02","C-2.1.1-16","C-2.1.1-17_01","C-2.1.1-17_02","C-2.1.1-18","C-2.1.1-19","C-2.1.1-20","C-2.1.1-21","C-2.1.1-23_01","C-2.1.1-23_02","C-2.1.1-24_01","C-2.1.1-24_02","C-2.1.1-25_01","C-2.1.1-25_02","C-2.1.1-26","C-2.1.1-27","C-2.1.1-28","C-2.1.1-30_01","C-2.1.1-30_02","C-2.1.1-30_03","C-2.1.1-31_01","C-2.1.1-31_02","C-2.1.1-32","C-2.1.1-33_01","C-2.1.1-33_02","C-2.1.1-33_03","C-2.1.1-34","C-2.1.1-35","C-2.1.1-36","C-2.1.1-37","C-2.1.1-38","C-2.1.1-39","C-2.1.1-40","C-2.1.1-41","C-2.1.1-42","C-2.1.1-43_01","C-2.1.1-43_02","C-2.1.1-44","C-2.1.1-45","C-2.1.1-46","C-2.1.1-47","C-2.1.1-48","C-2.1.1-49","C-2.1.1-50_01","C-2.1.1-50_02","C-2.1.1-51","C-2.1.1-52","C-2.1.1-53","C-2.1.1-54","C-2.1.1-55","C-2.1.1-56","C-2.1.1-57","C-2.1.1-58","C-2.1.1-59","C-2.1.1-60","C-2.1.1-61","C-2.1.1-62","C-2.1.1-63","C-2.1.1-64","C-2.1.1-65","C-2.1.1-66","C-2.1.1-67_01","C-2.1.1-67_02","C-2.1.1-68_01","C-2.1.1-68_02","C-2.1.1-68_03","C-2.1.1-70","C-2.1.1-71","C-2.1.1-72","C-2.1.1-73","C-2.1.1-DISP","C-2.1.3_01","C-2.1.3_02","C-2.1.3_03","C-2.1.3_04","C-2.1.3-01","C-2.1.3-02","C-2.1.3-03","C-2.1.3-04","C-2.1.3-05","C-2.1.3-06","C-2.1.3-07","C-2.1.3-08","C-2.1.3-09","C-2.1.3-10","C-2.1.3-11","C-2.1.3-12","C-2.1.3-13","C-2.1.3-14_01","C-2.1.3-14_02","C-2.1.3-15","C-2.1.3-16","C-2.1.3-17","C-2.1.3-18","C-2.1.3-19","C-2.1.3-20","C-2.1.3-21","C-2.1.3-22","C-2.1.3-24_01","C-2.1.3-24_02","C-2.1.3-25","C-2.1.3-26","C-2.1.3-27","C-2.1.4_01","C-2.1.4-01","C-2.1.4-02","C-2.1.4-03","C-2.1.4-04","C-2.1.4-05","C-2.1.4-06","C-2.1.4-07_01","C-2.1.4-07_02","C-2.1.4-08","C-2.1.4-09","C-2.1.4-10","C-2.1.4-11","C-2.1.4-12","C-2.1.4-13","C-2.1.4-14","C-2.1.4-15","C-2.1.4-16","C-2.1.4-17","C-2.1.4-18","C-2.1.4-19_01","C-2.1.4-19_02","C-2.1.4-19_03","C-2.1.4-19_04","C-2.1.4-19_05","C-2.1.4-19_06","C-2.1.4-20","C-2.1.4-21","C-2.1.4-22","C-2.1.4-23","C-2.1.4-24","C-2.1.4-25","C-2.1.4-26","C-2.1.4-27","C-2.1.4-28","C-2.1.4-29","C-2.1.4-30_01","C-2.1.4-30_02","C-2.1.4-31","C-2.1.4-32_01","C-2.1.4-32_02","C-2.1.4-33_01","C-2.1.4-33_02","C-2.1.4-34_01","C-2.1.4-34_02","C-2.1.4-35","C-2.1.4-36","C-2.1.4-37","C-2.1.4-38","C-2.1.4-39","C-2.1.4-40_01","C-2.1.4-40_02","C-2.1.4-41","C-2.1.4-42","C-2.1.5_01","C-2.1.5_02","C-2.1.5_03","C-2.1.5_04","C-2.1.5-01","C-2.1.5-02","C-2.1.5-03","C-2.1.5-05","C-2.1.5-06","C-2.1.5-07","C-2.1.5-08","C-2.1.5-09","C-2.1.5-10","C-2.1.5-11_01","C-2.1.5-11_02","C-2.1.5-11_03","C-2.1.5-11_04","C-2.1.5-12","C-2.1.5-13","C-2.1.5-14","C-2.1.5-15","C-2.1.5-16","C-2.1.5-17","C-2.1.5-18","C-2.1.5-19","C-2.1.5-20","C-2.1.6_01","C-2.1.6_02","C-2.1.6-01","C-2.1.6-02","C-2.1.6-03","C-2.1.6-04","C-2.1.6-05","C-2.1.6-06","C-2.1.6-07","C-2.1.6-08","C-2.1.6-09","C-2.1.6-10","C-2.1.6-11_01","C-2.1.6-11_02","C-2.1.6-12","C-2.1.6-13","C-2.1.6-14","C-2.1.6-15","C-2.1.6-16","C-2.1.6-17","C-2.1.6-18","C-2.1.6-19","C-2.1.6-20","C-2.1.6-21","C-2.1.6-22","C-2.1.6-23","C-2.1.6-24","C-2.1.6-25","C-2.1.6-26","C-2.2.1_01","C-2.2.1_02","C-2.2.1_03","C-2.2.1-01","C-2.2.1-02","C-2.2.1-03","C-2.2.1-04","C-2.2.1-05","C-2.2.1-06_01","C-2.2.1-06_02","C-2.2.1-07","C-2.2.1-08","C-2.2.1-09","C-2.2.1-10","C-2.2.1-11","C-2.2.1-12","C-2.2.1-13","C-2.2.1-14","C-2.2.1-16","C-2.2.1-17","C-2.2.1-18","C-2.2.1-19","C-2.2.1-20","C-2.2.1-22","C-3.2.1-01","C-3.2.1-02_01","C-3.2.1-02_02","C-3.2.1-03","C-3.2.1-04","C-3.2.1-05","EE-1.1_1","EE-1.1_2","EE-1.2","EE-2.1_1","EE-2.1_2","EE-2.1_3","EE-2.1_4","EE-2.2_1","EE-2.2_2","EE-2.2_3","EE-2.2_4","EE-2.3_1","EE-2.3_2","EE-2.3_3","EE-2.3_4","EE-2.4_1","EE-2.4_2","EE-2.4_3","EE-2.4_4","EE-2.5_1","EE-2.5_2","EE-2.6_1","EE-4.1_1","EE-4.1_2","EE-4.2_2","EE-4.2_3","EE-4.3_2","EE-4.4_2","EE-4.5_2","EE-4.6_2","EE-4.7_1","EP-2.1","EP-2.2","EP-2.3","EP-2.4","EP-2.5","EP-4.2","EP-4.3","EP-4.4","EP-4.5","EP-4.6","ET-2.1","ET-2.2","ET-2.3","ET-2.4","ET-2.5","INS-C.1.1","INS-C.1.2","INS-C.1.3","INS-C.1.4","INS-C.1.5","INS-C.2.1","INS-C.2.1_1","INS-C.2.2","INS-C.2.3","INS-C.2.4","INS-C.2.5_1","INS-C.2.6","INS-C.2.7","INS-C.3.1","INS-C.3.2","INS-C.3.3","INS-C.4.1","INS-C.4.2","INS-C.5.1","INS-C.5.2","INS-C.6.1","INS-C.6.2","INS-C.BT","INS-C.EST","INS-C.NEU","INS-C.PE","INS-DISP.2.1","INS-DISP.2.2","INS-DISP.6.1","INS-GM.01","INS-GM.02","INS-GM.03","INS-GM.04","INS-GM.05","INS-GM.06","INS-GM.07","INS-HVAC.01","INS-HVAC.02","INS-HVAC.03","INS-L.1","INS-L.2","INS-L.3","INS-L.4","INS-L.5","INS-L.6","INS-L.7","INS-L.8","INS-L.9","INS-L.10","INS-L.11","INS-L.12","INS-L.13","INS-TD","INS-TR.01","INS-TR.02","INS-TR.03","INS-TR.04","INS-TR.05","INS-TR.06","INS-TR.07","INS-TR.08","INS-TR.09","INS-TR.10","INS-TR.11","INS-TR.12","INS-TR.13","INS-TR.14","INS-TR.15","INS-TR.16","INS-TR.17","P-01","P-02","P-03","P-04","T-1.3","T-1.4","T-2.2_1","T-2.2_2","T-2.6_1","T-2.6_2","T-2.7","T-3.2_2","T-3.3_6","T-3.4","T-4.3","T-4.7","T-4.8","U+C-4.1.1","U+C-4.1.1-01","U+C-4.1.1-02","U+C-4.1.1-03","U+C-4.1.1-04","U+C-4.1.1-05","U+C-4.1.1-06","U+C-4.1.1-07","U+C-4.1.1-08","U+C-4.1.1-09","U+C-4.1.1-10","U+C-4.1.1-11","U+C-4.1.1-12","U+C-4.1.1-13","U+C-4.1.1-14","U+C-4.1.1-15","U+C-4.1.1-16","U+C-4.1.1-17","U+C-4.1.2-01","U+C-4.1.2-02_01","U+C-4.1.2-02_02","U+C-4.1.2-03","U+C-4.1.2-04","U+C-4.1.2-05","U+C-4.1.2-06","U+C-4.1.3_01","U+C-4.1.3-01","U+C-4.1.3-02","U+C-4.1.3-03","U+C-4.1.3-04","U+C-4.1.3-05","U+C-4.1.4-01","U+C-4.1.4-02","U+C-4.1.4-03","U+C-4.1.4-04","U+C-4.1.4-05","U+C-4.1.4-06","U+C-4.1.4-07","U+C-4.1.4-08","U+C-4.1.5_01","U+C-4.1.5-01","U+C-4.1.5-02","U+C-4.1.5-03","U+C-4.1.5-04","U+C-4.1.5-05","U+C-4.1.5-06","U+C-4.1.5-07","U+C-4.1.7-01_01","U+C-4.1.7-01_02","U+C-4.1.7-01_03","U+C-4.2","U+C-4.2.1","U+C-4.2.1_01","U+C-4.2.1_02","U+C-4.2.1_03","U+C-4.2.1_04","U+C-4.2.1_05","U+C-4.2.1_06","U+C-4.2.1-01","U+C-4.2.1-02","U+C-4.2.1-03","U+C-4.2.1-04","U+C-4.2.1-05","U+C-4.2.1-06","U+C-4.2.1-07","U+C-4.2.1-08","U+C-4.2.1-09","U+C-4.2.1-10","U+C-4.2.1-11","U+C-4.2.1-12","U+C-4.2.1-13","U+C-4.2.1-14_01","U+C-4.2.1-14_02","U+C-4.2.1-15","U+C-4.2.1-16","U+C-4.2.1-17","U+C-4.2.1-18","U+C-4.2.1-19","U+C-4.2.1-20","U+C-4.2.1-21_01","U+C-4.2.1-21_02","U+C-4.2.1-21_03","U+C-4.2.1-21_04","U+C-4.2.1-22","U+C-4.2.1-23","U+C-4.2.1-24","U+C-4.2.1-25","U+C-4.2.1-26","U+C-4.2.1-27","U+C-4.2.1-27_01","U+C-4.2.1-27_02","U+C-4.2.1-27_03","U+C-4.2.1-27_04","U+C-4.2.1-27_05","U+C-4.2.1-28","U+C-4.2.1-29","U+C-4.2.1-30","U+C-4.2.2_01","U+C-4.2.2-01_01","U+C-4.2.2-01_02","U+C-4.2.2-01_03","U+C-4.2.2-02","U+C-4.2.2-03","U+C-4.2.2-04","U+C-4.2.2-05","U+C-4.2.2-06","U+C-4.2.2-07","U+C-4.2.2-08","U+C-4.2.2-09","U+C-4.2.2-10","U+C-4.2.2-11","U+C-4.2.2-12","U+C-4.2.2-13_01","U+C-4.2.2-13_02","U+C-4.2.2-14","U+C-4.2.2-15","U+C-4.2.2-16","U+C-4.2_01","U+C-4.2-01","U+C-4.2-02","U+C-4.2-03","U+C-4.2-04","U+C-4.2-05","U+C-4.2-06","U+C-4.2-07","U+C-4.2-08","U+C-4.2-09","U+C-4.2-10","U+C-4.2-11","U+C-4.2-12","U+C-4.2-13","U+C-4.2-14","U+C-4.2-15","U+C-4.2-16","U+C-4.2-17","U+C-4.2-18_01","U+C-4.2-18_02","U+C-4.2-19","U+C-4.2-20","U+C-4.2-21","U+C-4.2-22","U-1.1_01","U-1.1-04","U-1.1-05","U-1.1-07","U-1.1-08","U-2.1.1_01","U-2.1.1_02","U-2.1.1_03","U-2.1.1-01","U-2.1.1-02","U-2.1.1-03","U-2.1.1-04","U-2.1.1-05","U-2.1.1-06","U-2.1.1-07","U-2.1.1-08","U-2.1.1-09","U-2.1.1-10","U-2.1.1-11","U-2.1.1-12","U-2.1.1-13","U-2.1.1-14","U-2.1.1-15_01","U-2.1.1-15_02","U-2.1.1-15_03","U-2.1.1-16","U-2.1.1-17_01","U-2.1.1-17_02","U-2.1.1-17_03","U-2.1.1-17_04","U-2.1.1-18_01","U-2.1.1-18_02","U-2.1.1-19","U-2.1.1-20","U-2.1.1-21_01","U-2.1.1-21_02","U-2.1.1-22_01","U-2.1.1-22_02","U-2.1.1-23_01","U-2.1.1-23_02","U-2.1.1-24","U-2.1.1-25","U-2.1.1-27","U-2.1.1-28","U-2.1.1-29","U-2.1.1-29.1","U-2.1.1-30_01","U-2.1.1-30_02","U-2.1.1-31","U-2.1.1-32","U-2.1.1-33","U-2.1.1-34","U-2.1.1-35_01","U-2.1.1-35_02","U-2.1.1-36_01","U-2.1.1-36_02","U-2.1.1-36_03","U-2.1.1-37","U-2.1.1-38","U-2.1.1-39","U-2.1.1-40","U-2.1.1-41_01","U-2.1.1-41_02","U-2.1.1-42_01","U-2.1.1-42_02","U-2.1.1-43","U-2.1.1-44","U-2.1.1-45","U-2.1.1-46","U-2.1.1-47","U-2.1.1-48","U-2.1.1-49_01","U-2.1.1-49_02","U-2.1.1-50","U-2.1.1-51","U-2.1.1-52","U-2.1.1-53","U-2.1.1-55","U-2.1.1-56","U-2.1.1-57","U-2.1.1-58","U-2.1.1-59","U-2.2.1-01","U-2.2.1-01_01","U-2.2.1-01_02","U-2.2.1-02","U-2.2.1-04","U-2.2.1-05","U-2.2.1-06","U-2.2.1-07","U-2.2.1-07_01","U-2.2.1-07_02","U-2.2.1-11","U-2.2.1-12","U-2.2.1-13","U-2.2.1-14","U-2.2.1-16","U-2.2.2","U-2.2.2_01","U-2.2.2_02","U-2.2.2_03","U-2.2.2-01","U-2.2.2-02","U-2.2.2-03","U-2.2.2-04","U-2.2.2-05","U-2.2.2-06","U-2.2.2-07","U-2.2.2-08","U-2.2.2-09","U-2.2.2-10_01","U-2.2.2-10_02","U-2.2.2-11_01","U-2.2.2-11_02","U-2.2.2-11_03","U-2.2.2-11_04","U-2.2.2-12_01","U-2.2.2-12_02","U-2.2.2-13","U-2.2.2-14","U-2.2.2-15","U-2.2.2-16","U-2.2.2-17","U-2.2.2-18","U-2.2.2-19","U-2.2.2-20","U-2.2.2-21","U-2.2.2-22","U-2.2.2-23","U-2.2.2-24","U-2.2.2-25","U-2.2.2-26","U-2.2.2-27_01","U-2.2.2-27_02","U-2.2.2-28","U-2.2.2-30","U-2.2.2-31","U-2.2.2-32_01","U-2.2.2-32_02","U-2.2.2-33","U-2.2.2-34_01","U-2.2.2-34_02","U-2.2.2-35","U-2.2.2-36","U-2.2.2-37","U-2.2.2-38","U-2.2.2-39","U-2.2.2-40","U-2.2.2-41","U-2.2.2-42","U-2.2.2-43","U-2.2.2-44","U-2.2.2-45","U-2.2.2-46","U-2.2.2-47","U-2.2.2-48","U-2.2.2-49","U-2.2.2-50","U-2.2.2-51","U-2.2.2-52","U-2.2.2-53","U-2.2.2-54","U-2.2.2-55","U-2.2.3_01","U-2.2.3_02","U-2.2.3-01","U-2.2.3-02","U-2.2.3-03","U-2.2.3-04","U-2.2.3-05","U-2.2.3-06","U-2.2.3-07","U-2.2.3-08","U-2.2.3-09","U-2.2.3-10","U-2.2.3-11","U-2.2.3-12","U-2.2.3-13_01","U-2.2.3-13_02","U-2.2.3-15","U-2.2.3-16","U-2.2.3-17","U-2.2.3-18","U-2.2.3-19","U-2.2.3-20","U-2.2.3-21","U-2.2.3-22","U-2.2.3-23","U-2.2.3-24","U-2.2.3-25","U-2.2.3-26","U-2.2.3-27","U-2.3.1_01","U-2.3.1_02","U-2.3.1_03","U-2.3.1_04","U-2.3.1_05","U-2.3.1_06","U-2.3.1-01","U-2.3.1-02","U-2.3.1-03","U-2.3.1-04","U-2.3.1-05","U-2.3.1-06","U-2.3.1-07","U-2.3.1-08","U-2.3.1-09","U-2.3.1-10","U-2.3.1-11","U-2.3.1-12","U-2.3.1-13","U-2.3.1-14","U-2.3.1-15_01","U-2.3.1-15_02","U-2.3.1-15_03","U-2.3.1-15_04","U-2.3.1-15_05","U-2.3.1-15_06","U-2.3.1-15_07","U-2.3.1-16_01","U-2.3.1-16_02","U-2.3.1-16_03","U-2.3.1-16_04","U-2.3.1-16_05","U-2.3.1-16_06","U-2.3.1-17","U-2.3.1-18","U-2.3.1-19","U-2.3.1-20","U-2.3.1-21","U-2.3.1-22","U-2.3.1-23","U-2.3.1-24","U-2.3.1-25","U-2.3.1-26","U-2.3.1-27","U-2.3.1-28","U-2.3.1-29","U-2.3.1-30","U-2.3.1-31","U-2.3.1-32","U-2.3.1-33","U-2.3.1-34","U-2.3.1-35","U-2.3.1-36","U-2.3.1-37","U-2.3.1-38","U-2.3.1-39","U-2.3.1-40","U-2.3.1-41","U-2.3.1-42","U-2.3.4_01","U-2.3.4","U-2.3.4_02","U-2.3.4-01","U-2.3.4-02_01","U-2.3.4-02_02","U-2.3.4-03","U-2.3.4-04","U-2.3.4-05","U-2.3.4-06","U-2.3.4-07","U-2.3.4-08","U-2.3.4-09","U-2.3.4-10","U-2.3.4-11","U-2.3.4-12","U-2.3.4-13","U-2.3.4-14","U-2.3.4-15","U-2.3.4-16_01","U-2.3.4-16_02","U-2.3.4-17","U-2.3.4-18_01","U-2.3.4-18_02","U-2.3.4-19","U-2.3.4-20","U-2.4.1-01_01","U-2.4.1-01_02","U-2.4.1-01_03","U-2.4.1-01_04","U-2.4.1-02","U-2.4.1-03","U-2.4.1-04","U-2.4.1-05","U-2.4.1-06","U-2.4.1-07","U-2.4.1-08","U-2.4.1-09","U-2.4.1-10","U-2.4.1-11","U-2.4.1-12","U-2.4.1-13","U-2.4.1-14","U-2.4.1-15","U-2.4.2_01","U-2.4.2_02","U-2.4.2_03","U-2.4.2_04","U-2.4.2_05","U-2.4.2_06","U-2.4.2_07","U-2.4.2_08","U-2.4.2_09","U-2.4.2_10","U-2.4.2_11","U-2.4.2_12","U-2.4.2_13","U-2.4.2_14","U-2.4.2_15","U-2.4.2_16","U-2.4.2-01_401","U-2.4.2-01_402","U-2.4.2-01_404","U-2.4.2-01_406","U-2.4.2-01_408","U-2.4.2-01_410","U-2.4.2-01_416","U-2.4.2-01_418","U-2.4.2-01_420","U-2.4.2-01_422","U-2.4.2-01_423","U-2.4.2-01_424","U-2.4.2-01_425","U-2.4.2-01_427","U-2.4.2-01_429","U-2.4.2-01_431","U-2.4.2-01_437","U-2.4.2-01_438","U-2.4.2-01_440","U-2.4.2-01_442","U-2.4.2-01_444","U-2.4.2-01_446","U-2.4.2-01_447","U-2.4.2-01_501","U-2.4.2-01_502","U-2.4.2-01_504","U-2.4.2-01_506","U-2.4.2-01_508","U-2.4.2-01_512","U-2.4.2-01_516","U-2.4.2-01_518","U-2.4.2-01_520","U-2.4.2-01_522","U-2.4.2-01_523","U-2.4.2-01_524","U-2.4.2-01_525","U-2.4.2-01_527","U-2.4.2-01_529","U-2.4.2-01_531","U-2.4.2-01_539","U-2.4.2-01_541","U-2.4.2-01_543","U-2.4.2-01_545","U-2.4.2-01_546","U-2.4.2-02_403","U-2.4.2-02_405","U-2.4.2-02_407","U-2.4.2-02_409","U-2.4.2-02_413","U-2.4.2-02_414","U-2.4.2-02_415","U-2.4.2-02_417","U-2.4.2-02_419","U-2.4.2-02_421","U-2.4.2-02_426","U-2.4.2-02_428","U-2.4.2-02_430","U-2.4.2-02_432","U-2.4.2-02_433","U-2.4.2-02_434","U-2.4.2-02_439","U-2.4.2-02_441","U-2.4.2-02_443","U-2.4.2-02_445","U-2.4.2-02_503","U-2.4.2-02_505","U-2.4.2-02_507","U-2.4.2-02_509","U-2.4.2-02_510","U-2.4.2-02_513","U-2.4.2-02_514","U-2.4.2-02_515","U-2.4.2-02_517","U-2.4.2-02_519","U-2.4.2-02_521","U-2.4.2-02_526","U-2.4.2-02_528","U-2.4.2-02_530","U-2.4.2-02_532","U-2.4.2-02_533","U-2.4.2-02_534","U-2.4.2-02_537","U-2.4.2-02_538","U-2.4.2-02_540","U-2.4.2-02_542","U-2.4.2-02_544","U-2.4.2-03_411","U-2.4.2-03_412","U-2.4.2-03_435","U-2.4.2-03_436","U-2.4.2-03_511","U-2.4.2-03_535","U-2.4.2-03_536","U-2.4.2-04_01","U-2.4.2-04_02","U-2.4.2-05_01","U-2.4.2-05_02","U-2.4.2-06_01","U-2.4.2-06_02","U-2.4.2-07_01","U-2.4.2-07_02","U-2.4.2-08_01","U-2.4.2-08_02","U-2.4.2-08_03","U-2.4.2-08_04","U-2.4.2-09_01","U-2.4.2-09_02","U-2.4.2-09_03","U-2.4.2-09_04","U-2.4.2-09_05","U-2.4.2-09_06","U-2.4.2-09_07","U-2.4.2-09_08","U-2.4.2-10_01","U-2.4.2-10_02","U-2.4.2-10_03","U-2.4.2-10_04","U-2.4.2-11_01","U-2.4.2-11_02","U-2.4.2-11_03","U-2.4.2-11_04","U-2.4.2-11_05","U-2.4.2-11_06","U-2.4.2-11_07","U-2.4.2-11_08","U-2.4.2-12_01","U-2.4.2-12_02","U-2.4.2-12_03","U-2.4.2-12_04","U-2.4.2-12_05","U-2.4.2-12_06","U-2.4.2-12_07","U-2.4.2-12_08","U-2.4.2-13_01","U-2.4.2-13_02","U-2.4.2-13_03","U-2.4.2-13_04","U-2.4.2-14_01","U-2.4.2-14_02","U-2.4.2-15_01","U-2.4.2-15_02","U-2.4.2-16_01","U-2.4.2-16_02","U-2.4.2-16_03","U-2.4.2-16_04","U-2.4.2-17","U-2.4.2-17_01","U-2.4.2-17_02","U-2.4.2-18_01","U-2.4.2-18_02","U-2.4.2-19_01","U-2.4.2-19_02","U-2.4.2-20_01","U-2.4.2-20_02","U-2.4.2-21_01","U-2.4.2-21_02","U-2.4.2-22_01","U-2.4.2-22_02","U-2.4.2-23_01","U-2.4.2-23_02","U-2.4.2-24_01","U-2.4.2-24_02","U-2.4.2-25_01","U-2.4.2-25_02","U-2.4.2-26_01","U-2.4.2-26_02","U-2.4.2-27_01","U-2.4.2-27_02","U-2.4.2-28_01","U-2.4.2-28_02","U-2.4.4","U-2.4.4_01","U-2.4.4_02","U-2.4.4_03","U-2.4.4_04","U-2.4.4_05","U-2.4.4_06","U-2.4.4_07","U-2.4.4_08","U-2.4.4_09","U-2.4.4-01_301","U-2.4.4-01_302","U-2.4.4-01_304","U-2.4.4-01_306","U-2.4.4-01_308","U-2.4.4-01_310","U-2.4.4-01_316","U-2.4.4-01_318","U-2.4.4-01_320","U-2.4.4-01_321","U-2.4.4-01_322","U-2.4.4-01_323","U-2.4.4-01_325","U-2.4.4-01_327","U-2.4.4-01_333","U-2.4.4-01_334","U-2.4.4-01_336","U-2.4.4-01_338","U-2.4.4-01_340","U-2.4.4-01_342","U-2.4.4-01_343","U-2.4.4-02_303","U-2.4.4-02_305","U-2.4.4-02_307","U-2.4.4-02_309","U-2.4.4-02_313","U-2.4.4-02_314","U-2.4.4-02_315","U-2.4.4-02_317","U-2.4.4-02_319","U-2.4.4-02_324","U-2.4.4-02_326","U-2.4.4-02_328","U-2.4.4-02_329","U-2.4.4-02_330","U-2.4.4-02_335","U-2.4.4-02_337","U-2.4.4-02_339","U-2.4.4-02_341","U-2.4.4-03_311","U-2.4.4-03_312","U-2.4.4-03_331","U-2.4.4-03_332","U-2.4.4-04","U-2.4.4-05","U-2.4.4-06","U-2.4.4-07","U-2.4.4-08_01","U-2.4.4-08_02","U-2.4.4-09_01","U-2.4.4-09_02","U-2.4.4-09_03","U-2.4.4-09_04","U-2.4.4-10_01","U-2.4.4-10_02","U-2.4.4-11_01","U-2.4.4-11_02","U-2.4.4-11_03","U-2.4.4-11_04","U-2.4.4-12_01","U-2.4.4-12_02","U-2.4.4-12_03","U-2.4.4-12_04","U-2.4.4-13_01","U-2.4.4-13_02","U-2.4.4-14","U-2.4.4-15","U-2.4.4-16_01","U-2.4.4-16_02","U-2.4.4-17","U-2.4.4-18","U-2.4.4-19","U-2.4.4-20","U-2.4.4-21_01","U-2.4.4-21_02","U-2.4.4-22","U-2.4.4-23","U-2.4.4-24","U-2.4.4-25","U-2.4.4-26","U-2.4.4-27","U-2.4.4-28","U-2.4.4-30","U-2.4.6_01","U-2.4.6-01","U-2.4.6-02","U-2.4.6-03","U-2.4.6-04","U-2.4.6-05","U-2.4.8_01","U-2.4.8_02","U-2.4.8_03","U-2.4.8_04","U-2.4.8_05","U-2.4.8_06","U-2.4.8-01","U-2.4.8-02","U-2.4.8-03","U-2.4.8-04","U-2.4.8-05","U-2.4.8-06","U-2.4.8-07","U-2.4.8-08","U-2.4.8-09_01","U-2.4.8-09_02","U-2.4.8-09_03","U-2.4.8-09_04","U-2.4.8-09_05","U-2.4.8-09_06","U-2.4.8-09_07","U-2.4.8-09_08","U-2.4.8-09_09","U-2.4.8-09_10","U-2.4.8-09_11","U-2.4.8-10","U-2.4.8-11_01","U-2.4.8-11_02","U-2.4.8-11_03","U-2.4.8-11_04","U-2.4.8-11_05","U-2.4.8-12","U-2.4.8-13","U-2.4.8-14","U-2.4.8-15","U-2.4.8-16","U-2.4.8-18","U-2.4.8-19","U-2.4.8-20","U-2.4.8-21","U-2.4.8-22","U-2.4.8-23","U-2.4.8-24","U-2.4.8-25","U-2.4.8-26","U-2.4.8-27","U-2.4.8-28","U-2.4.8-29_01","U-2.4.8-29_02","U-2.4.8-29_03","U-2.4.8-29_04","U-2.4.8-29_05","U-2.4.8-29_06","U-2.4.8-29_07","U-2.4.8-30","U-2.4.8-31_01","U-2.4.8-31_02","U-2.4.8-31_03","U-2.4.8-32","U-2.4.8-33","U-2.4.8-34","U-2.4.8-35","U-2.4.8-36","U-2.4.8-37","U-2.4.8-38","U-2.4.8-39","U-2.4.8-40","U-2.4.8-41","U-2.4.8-42","U-2.4.8-43","U-2.4.8-44","U-2.4.8-45","U-2.4.8-46","U-2.4.8-47_01","U-2.4.8-47_02","U-2.4.8-48_01","U-2.4.8-48_02","U-2.4.8-48","U-2.4.8-49","U-2.4.8-50","U-2.4.8-51","U-2.4.8-52","U-2.4.8-53","U-2.4.8-54","U-2.4.8-55","U-2.5.1_01","U-2.5.1-01_01","U-2.5.1-01_02","U-2.5.1-01_03","U-2.5.1-01_04","U-2.5.1-02","U-2.5.1-03","U-2.5.1-04","U-2.5.6-01","U-2.5.6-02","U-2.5.6-03","U-3.1.1","U-3.1.1_01","U-3.1.1_02","U-3.1.1-01","U-3.1.1-02","U-3.1.1-03","U-3.1.1-04","U-3.1.1-05","U-3.1.1-06","U-3.1.1-07","U-3.1.1-08","U-3.1.1-08_01","U-3.1.1-08_02","U-3.1.1-19","U-3.1.1-20","U-3.1.1-21","U-3.1.1-22","U-3.1.1-23","U-3.1.1-24","U-3.1.1-25","U-3.1.1-26","U-3.1.1-27","U-3.1.2","U-3.1.2-01","U-3.1.2-02","U-3.1.2-03","U-3.1.2-04","U-3.1.2-05","U-3.1.3_01","U-3.1.3_02","U-3.1.3-01","U-3.1.3-02","U-3.1.3-03","U-3.1.3-04","U-3.1.3-05","U-3.1.3-06_01","U-3.1.3-06_02","U-3.1.3-07","U-3.1.3-08","U-3.1.3-09","U-3.1.4","U-3.1.4_01","U-3.1.4-01","U-3.1.4-02","U-3.1.4-03","U-3.1.4-04","U-3.1.4-05","U-3.1.4-08","U-3.1.4-09","U-3.1.4-10","U-3.1.4-11","U-3.1.4-12_01","U-3.1.4-12_02","U-3.1.4-13","U-3.1.4-14","U-3.1.4-15","U-3.1.4-16","U-3.2.1-01","U-3.2.1-03","U-3.2.1-04","U-3.2.1-05","U-3.2.3-01","U-3.2.3-02","U-3.2.3-03","U-3.2.3-04","U-3.2.3-05","U-3.2.3-06","U-3.2.3-08","U-3.2.4-01","U-3.2.6_01","U-3.2.6_02","U-3.2.6_03","U-3.2.6-01_01","U-3.2.6-01_02","U-3.2.6-01_03","U-3.2.6-01_04","U-3.2.6-01_05","U-3.2.6-01_06","U-3.2.6-01_07","U-3.2.6-01_08","U-3.2.6-02","U-3.2.6-03","U-3.2.6-04","U-3.2.6-05","U-3.2.6-06","U-3.2.6-07","U-3.2.7-01_01","U-3.2.7-01_02","U-3.2.7-01_03","U-3.2.7-01_04","U-3.2.7-02","U-3.2.7-03","U-3.2.8-01","U-3.2.8-02","U-3.2.8-03","U-3.2.8-04","Z_CIRC_01_01","Z_CIRC_01_02","Z_CIRC_01_03","Z_CIRC_01_04","Z_CIRC_01_05","Z_CIRC_01_06","Z_CIRC_01_07","Z_CIRC_02_01","Z_CIRC_02_02","Z_CIRC_02_03","Z_CIRC_02_04","Z_CIRC_02_05","Z_CIRC_02_06","Z_CIRC_02_07","Z_CIRC_02_08","Z_CIRC_02_09","Z_CIRC_02_10","Z_CIRC_02_11","Z_CIRC_02_12","U-3.2.1-02"]);
const CODIGOS_QR_LISTA = [...CODIGOS_QR_VALIDOS]; // array para filtrar sugerencias

// ── Valida que un código esté en la lista maestra ──
window.esCodigoQrValido = (codigo) => CODIGOS_QR_VALIDOS.has(String(codigo || "").trim().toUpperCase());

// ── Activa el autocompletado con validación en el input ga-codigo-area ──
function iniciarAutocompletadoCodigoArea() {
    const input    = document.getElementById("ga-codigo-area");
    const nota     = document.getElementById("ga-codigo-area-nota");
    if (!input || input.disabled) return;

    // Crear dropdown si no existe
    let dropdown = document.getElementById("ga-codigo-area-dropdown");
    if (!dropdown) {
        const dk = window._esOscuro !== false;
        dropdown = document.createElement("ul");
        dropdown.id = "ga-codigo-area-dropdown";
        dropdown.className = dk
            ? "absolute z-[200] w-full bg-[#141b2b] border border-slate-700 rounded-xl shadow-xl max-h-48 overflow-y-auto text-xs font-mono mt-1 hidden"
            : "absolute z-[200] w-full bg-white border border-slate-200 rounded-xl shadow-xl max-h-48 overflow-y-auto text-xs font-mono mt-1 hidden";
        input.parentElement.style.position = "relative";
        input.parentElement.appendChild(dropdown);
    }

    // ── Bloquear / desbloquear el resto del formulario ──
    const CAMPOS_FORM = ["ga-nombre-area", "ga-piso", "ga-gfh", "ga-btn-clonar"];
    const setFormularioBloqueado = (bloqueado) => {
        CAMPOS_FORM.forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            el.disabled = bloqueado;
            el.style.opacity = bloqueado ? "0.35" : "";
            el.style.pointerEvents = bloqueado ? "none" : "";
        });
        const contenedor = document.getElementById("ga-contenedor-ubicaciones");
        if (contenedor) {
            contenedor.style.opacity = bloqueado ? "0.35" : "";
            contenedor.style.pointerEvents = bloqueado ? "none" : "";
        }
        const btnGuardar = document.querySelector("#form-crear-area button[type=submit], #form-crear-area .btn-guardar-area") ||
                           document.querySelector("button.btn-guardar-area");
        // también deshabilitar el botón guardar área buscándolo por texto
        document.querySelectorAll("button").forEach(btn => {
            if (btn.textContent.trim().includes("Guardar Área")) {
                btn.disabled = bloqueado;
                btn.style.opacity = bloqueado ? "0.35" : "";
            }
        });
    };

    // Al iniciar, el formulario empieza bloqueado hasta que se elija un código válido
    setFormularioBloqueado(true);

    let _avisoYaRegistradoMostrado = false;

    const mostrarSugerencias = () => {
        const termino = input.value.trim().toUpperCase();
        dropdown.innerHTML = "";
        _avisoYaRegistradoMostrado = false;
        if (!termino) { dropdown.classList.add("hidden"); actualizarNota(""); setFormularioBloqueado(true); return; }

        const coincidencias = CODIGOS_QR_LISTA
            .filter(c => c.toUpperCase().includes(termino))
            .slice(0, 10);

        if (coincidencias.length === 0) {
            dropdown.classList.add("hidden");
        } else {
            coincidencias.forEach(codigo => {
                const li = document.createElement("li");
                li.textContent = codigo;
                const yaRegistrada = obtenerAreasUnicas().some(a => a.codigo_qr.toUpperCase() === codigo.toUpperCase());
                const dk = window._esOscuro !== false;
                if (yaRegistrada) {
                    li.className = dk
                        ? "px-3 py-2 cursor-pointer bg-amber-950 text-amber-300 hover:bg-amber-900 font-mono font-bold border-b border-slate-800 last:border-0 flex justify-between items-center"
                        : "px-3 py-2 cursor-pointer bg-amber-50 text-amber-700 hover:bg-amber-100 font-mono font-bold border-b border-slate-100 last:border-0 flex justify-between items-center";
                    li.innerHTML = `<span>${codigo}</span><span class="text-[9px] bg-amber-200 text-amber-800 px-1.5 py-0.5 rounded-md ml-2 font-sans">Ya registrada</span>`;
                } else {
                    li.className = dk
                        ? "px-3 py-2 cursor-pointer hover:bg-lime-950 hover:text-lime-300 font-mono font-bold text-slate-300 border-b border-slate-800 last:border-0"
                        : "px-3 py-2 cursor-pointer hover:bg-lime-50 hover:text-lime-800 font-mono font-bold text-slate-700 border-b border-slate-100 last:border-0";
                }
                li.addEventListener("mousedown", (e) => {
                    e.preventDefault();
                    input.value = codigo;
                    dropdown.classList.add("hidden");
                    actualizarNota(codigo);
                });
                dropdown.appendChild(li);
            });
            dropdown.classList.remove("hidden");
        }
        actualizarNota(termino);
    };

    const limpiarInputCodigo = () => {
        input.value = "";
        if (nota) { nota.textContent = ""; nota.className = "text-[10px] mt-1.5"; }
        dropdown.classList.add("hidden");
        _avisoYaRegistradoMostrado = false;
        setFormularioBloqueado(true);
    };

    const mostrarAvisoYaRegistrada = (termino) => {
        // Usar requestAnimationFrame para no bloquear el render antes de mostrar el confirm
        requestAnimationFrame(() => {
            const areaData = obtenerAreasUnicas().find(a => a.codigo_qr.toUpperCase() === termino);
            const confirmar = confirm(`El área "${termino}" ya está registrada en la base de datos.\n\n¿Deseas ir a "Añadir Insumo" para agregar más insumos a esta área?`);
            limpiarInputCodigo();
            if (confirmar && areaData) {
                activarPestanaGestion("insumo");
                window.seleccionarAreaModal(
                    areaData.codigo_qr,
                    areaData.nombre_area || areaData.codigo_qr,
                    areaData.piso || "",
                    areaData.gfh || "",
                    areaData.insumos ? areaData.insumos.length : 0,
                    "ai"
                );
            }
        });
    };

    const actualizarNota = (termino) => {
        if (!nota) return;
        if (!termino) {
            nota.textContent = "";
            nota.className = "text-[10px] mt-1.5";
            setFormularioBloqueado(true);
            return;
        }
        const esValido = window.esCodigoQrValido(termino);
        const yaRegistrada = esValido && obtenerAreasUnicas().some(a => a.codigo_qr.toUpperCase() === termino);

        if (yaRegistrada) {
            nota.textContent = "";
            nota.className = "text-[10px] mt-1.5";
            setFormularioBloqueado(true);
            if (!_avisoYaRegistradoMostrado) {
                _avisoYaRegistradoMostrado = true;
                mostrarAvisoYaRegistrada(termino);
            }
        } else if (esValido) {
            nota.textContent = "✅ Código válido — registrado en los planos del hospital.";
            nota.className = "text-[10px] text-emerald-600 font-bold mt-1.5";
            setFormularioBloqueado(false);
        } else {
            nota.textContent = "⚠️ Código no válido — selecciona uno de la lista.";
            nota.className = "text-[10px] text-red-500 font-bold mt-1.5";
            setFormularioBloqueado(true);
        }
    };

    input.addEventListener("input", mostrarSugerencias);
    input.addEventListener("focus", mostrarSugerencias);
    input.addEventListener("blur", () => setTimeout(() => dropdown.classList.add("hidden"), 150));
}

window.abrirModalGestionAreas = (tabInicial = "crear") => {
    construirModalGestionAreas();
    poblarSelectsDeAreas();

    gaContadorUbicaciones = 0;
    document.getElementById("ga-contenedor-ubicaciones").innerHTML = "";
    crearTarjetaUbicacionGestion();

    activarPestanaGestion(tabInicial);

    // ── Si el modal se abrió tras un escaneo QR sin coincidencia, precargar el código de área ──
    const bannerQr = document.getElementById("ga-banner-qr-pendiente");
    const inputCodigo = document.getElementById("ga-codigo-area");
    const notaCodigo = document.getElementById("ga-codigo-area-nota");
    const dkCodigo = window._esOscuro !== false;
    if (window._codigoQrPendienteEscaneo) {
        if (bannerQr) { document.getElementById("ga-banner-qr-codigo").textContent = window._codigoQrPendienteEscaneo; bannerQr.classList.remove("hidden"); }
        if (inputCodigo) {
            inputCodigo.value = window._codigoQrPendienteEscaneo;
            inputCodigo.disabled = true;
            inputCodigo.className = dkCodigo
                ? "w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-slate-500 font-mono font-bold outline-none uppercase cursor-not-allowed"
                : "w-full bg-slate-100 border border-slate-300 rounded-lg px-3 py-2 text-slate-500 font-mono font-bold outline-none uppercase cursor-not-allowed";
        }
        if (notaCodigo) notaCodigo.textContent = "Vinculado automáticamente al código QR escaneado.";
    } else {
        if (bannerQr) bannerQr.classList.add("hidden");
        if (inputCodigo) {
            inputCodigo.value = "";
            inputCodigo.disabled = false;
            inputCodigo.className = dkCodigo
                ? "w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-slate-100 font-mono font-bold focus:border-lime-500 focus:ring-1 focus:ring-lime-500 outline-none uppercase"
                : "w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-slate-800 font-mono font-bold focus:border-lime-500 focus:ring-1 focus:ring-lime-500 outline-none uppercase";
        }
        if (notaCodigo) notaCodigo.textContent = "";
    }

    // ── Activar autocompletado con validación contra lista maestra ──
    iniciarAutocompletadoCodigoArea();

    // Eventos de pestañas
    document.querySelectorAll(".tab-gestion-btn").forEach(btn => {
        btn.addEventListener("click", () => activarPestanaGestion(btn.dataset.tabGestion));
    });

    // Cerrar modal
    const cerrar = () => {
        document.getElementById("modal-gestion-areas")?.remove();
        // Si se cierra sin guardar, descartar el código QR pendiente para no arrastrarlo a una próxima apertura
        window._codigoQrPendienteEscaneo = null;
    };
    document.getElementById("btn-cerrar-modal-gestion")?.addEventListener("click", cerrar);
    document.getElementById("btn-cancelar-modal-gestion")?.addEventListener("click", cerrar);

    // Cerrar dropdowns del modal al clicar fuera (buscadores de área "ai"/"rc"/"el" + ubicación)
    document.addEventListener("click", function manejadorModalDropdowns(e) {
        ["ai", "rc", "el"].forEach(prefijo => {
            const areaInput    = document.getElementById(`${prefijo}-area-input`);
            const areaDropdown = document.getElementById(`${prefijo}-area-dropdown`);
            if (areaInput && areaDropdown && !areaInput.contains(e.target) && !areaDropdown.contains(e.target)) {
                areaDropdown.classList.add("hidden");
            }
        });
        // Cerrar dropdown de ubicación
        const ubicInput    = document.getElementById("ai-ubicacion");
        const ubicDropdown = document.getElementById("ai-ubicacion-dropdown");
        if (ubicInput && ubicDropdown && !ubicInput.contains(e.target) && !ubicDropdown.contains(e.target)) {
            ubicDropdown.classList.add("hidden");
        }
        // Auto-limpiar listener cuando el modal ya no existe
        if (!document.getElementById("modal-gestion-areas")) {
            document.removeEventListener("click", manejadorModalDropdowns);
        }
    });

    // Clonar ubicación (pestaña Crear Área)
    document.getElementById("ga-btn-clonar")?.addEventListener("click", crearTarjetaUbicacionGestion);

    // ── Pestaña 2: Añadir Insumo y Pestaña 3/4: Registrar Ciclo / Eliminar Insumo ──
    // Los buscadores de área llaman a window.seleccionarAreaModal(), que a su vez dispara
    // window._actualizarInsumosCiclo / window._actualizarInsumosEliminar definidas abajo.

    // ── Pestaña 3: Registrar Ciclo — poblar insumos del área y mostrar historial ──
    window._actualizarInsumosCiclo = (codigoQr) => {
        const selectInsumo = document.getElementById("rc-insumo-select");
        const historialBox = document.getElementById("rc-historial-ciclos");
        if (!selectInsumo) return;
        const dk = window._esOscuro !== false;
        const claseDisabled = dk ? "w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-slate-500 font-medium outline-none"
                                  : "w-full bg-slate-100 border border-slate-300 rounded-lg px-3 py-2 text-slate-500 font-medium outline-none";
        const claseEnabled = dk ? "w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-slate-100 font-medium focus:border-lime-500 outline-none"
                                 : "w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-slate-800 font-medium focus:border-lime-500 outline-none";

        if (!codigoQr) {
            selectInsumo.innerHTML = `<option value="">Primero selecciona un área...</option>`;
            selectInsumo.disabled = true;
            selectInsumo.className = claseDisabled;
            historialBox?.classList.add("hidden");
            return;
        }

        const datos = window.misAreasHospital || [];
        const insumosDelArea = datos.filter(i => i.codigo_qr === codigoQr);

        selectInsumo.innerHTML = `<option value="">Selecciona un insumo...</option>` +
            insumosDelArea.map(i => `<option value="${i.id}">${window.obtenerTipoInsumoAgrupado ? window.obtenerTipoInsumoAgrupado(i.tipo_insumo) : i.tipo_insumo} — ${i.ubicacion_dentro_area || "Sin ubicación"}</option>`).join("");
        selectInsumo.disabled = false;
        selectInsumo.className = claseEnabled;
        historialBox?.classList.add("hidden");
    };

    document.getElementById("rc-insumo-select")?.addEventListener("change", (e) => {
        const insumoId = e.target.value;
        const historialBox = document.getElementById("rc-historial-ciclos");
        const listaCiclos = document.getElementById("rc-lista-ciclos");
        const promedioTxt = document.getElementById("rc-promedio-actual");

        if (!insumoId) { historialBox?.classList.add("hidden"); return; }

        const datos = window.misAreasHospital || [];
        const insumo = datos.find(i => i.id === insumoId);
        // Nota: c.fecha viene en formato "dd/mm/aaaa" (es-CO). Se usa el parser robusto en
        // vez de new Date(c.fecha) directo, que en JS lo interpretaría como mm/dd/aaaa.
        const ciclos = (insumo?.ciclos_consumo || []).slice().sort((a, b) => parsearFechaSeguimiento(null, b.fecha) - parsearFechaSeguimiento(null, a.fecha));
        const dk = window._esOscuro !== false;

        if (ciclos.length === 0) {
            listaCiclos.innerHTML = `<p class="text-[10px] ${dk ? "text-slate-500" : "text-slate-400"} italic">Aún no hay ciclos registrados para este insumo.</p>`;
            promedioTxt.textContent = "";
        } else {
            const filaClase = dk ? "bg-slate-900 border-slate-700" : "bg-white border-slate-200";
            const labelClase = dk ? "text-slate-400" : "text-slate-600";
            const valorClase = dk ? "text-slate-200" : "text-slate-800";
            listaCiclos.innerHTML = ciclos.map((c, idx) => `
                <div class="flex justify-between items-center text-[11px] ${filaClase} rounded-lg px-2.5 py-1.5 border gap-2">
                    <button type="button" onclick="window.eliminarCicloRegistrado('${insumoId}','${c.fecha_registro || ""}')" title="Eliminar este ciclo"
                            class="shrink-0 w-5 h-5 flex items-center justify-center rounded-full leading-none text-red-400 hover:text-white hover:bg-red-600 transition-colors cursor-pointer font-black">
                        ×
                    </button>
                    <span class="${labelClase} font-semibold flex-1">Ciclo ${ciclos.length - idx} · ${c.fecha || "Sin fecha"}</span>
                    <span class="font-black ${valorClase} shrink-0">${c.dias} día${Number(c.dias) !== 1 ? "s" : ""}</span>
                </div>`).join("");
            const promedio = (ciclos.reduce((s, c) => s + Number(c.dias || 0), 0) / ciclos.length).toFixed(1);
            promedioTxt.textContent = `📊 Promedio actual: ${promedio} días (${ciclos.length} ciclo${ciclos.length !== 1 ? "s" : ""})`;
        }
        historialBox?.classList.remove("hidden");
    });

    // ── Pestaña 4: Eliminar Insumo — poblar insumos del área y mostrar detalle ──
    window._actualizarInsumosEliminar = (codigoQr) => {
        const selectInsumo = document.getElementById("el-insumo-select");
        const detalleBox = document.getElementById("el-insumo-detalle");
        if (!selectInsumo) return;
        const dk = window._esOscuro !== false;
        const claseDisabled = dk ? "w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-slate-500 font-medium outline-none"
                                  : "w-full bg-slate-100 border border-slate-300 rounded-lg px-3 py-2 text-slate-500 font-medium outline-none";
        const claseEnabled = dk ? "w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-slate-100 font-medium focus:border-lime-500 outline-none"
                                 : "w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-slate-800 font-medium focus:border-lime-500 outline-none";

        if (!codigoQr) {
            selectInsumo.innerHTML = `<option value="">Primero selecciona un área...</option>`;
            selectInsumo.disabled = true;
            selectInsumo.className = claseDisabled;
            detalleBox?.classList.add("hidden");
            return;
        }

        const datos = window.misAreasHospital || [];
        const insumosDelArea = datos.filter(i => i.codigo_qr === codigoQr);

        selectInsumo.innerHTML = `<option value="">Selecciona un insumo...</option>` +
            insumosDelArea.map(i => `<option value="${i.id}">${window.obtenerTipoInsumoAgrupado ? window.obtenerTipoInsumoAgrupado(i.tipo_insumo) : i.tipo_insumo} — ${i.ubicacion_dentro_area || "Sin ubicación"} (${Math.round(i.porcentaje_actual ?? 0)}%)</option>`).join("");
        selectInsumo.disabled = false;
        selectInsumo.className = claseEnabled;
        detalleBox?.classList.add("hidden");
    };

    document.getElementById("el-insumo-select")?.addEventListener("change", (e) => {
        const insumoId = e.target.value;
        const detalleBox = document.getElementById("el-insumo-detalle");
        if (!insumoId) { detalleBox?.classList.add("hidden"); return; }

        const datos = window.misAreasHospital || [];
        const insumo = datos.find(i => i.id === insumoId);
        if (!insumo) { detalleBox?.classList.add("hidden"); return; }

        const dk = window._esOscuro !== false;
        const labelClase = dk ? "text-slate-200" : "text-slate-800";
        detalleBox.innerHTML = `
            <p><span class="font-black ${labelClase}">Tipo:</span> ${window.obtenerTipoInsumoAgrupado ? window.obtenerTipoInsumoAgrupado(insumo.tipo_insumo) : insumo.tipo_insumo}</p>
            <p><span class="font-black ${labelClase}">Ubicación:</span> ${insumo.ubicacion_dentro_area || "Sin ubicación"}</p>
            <p><span class="font-black ${labelClase}">Existencia actual:</span> ${Math.round(insumo.porcentaje_actual ?? 0)}%</p>
            <p><span class="font-black ${labelClase}">Ciclos registrados:</span> ${(insumo.ciclos_consumo || []).length}</p>`;
        detalleBox.classList.remove("hidden");
    });

    // ── Botón del footer — despacha según pestaña activa ──
    document.getElementById("btn-guardar-modal-gestion")?.addEventListener("click", async () => {
        if (window._tabGestionActiva === "crear")    await guardarNuevaAreaGestion();
        if (window._tabGestionActiva === "insumo")   await guardarInsumoAreaExistente();
        if (window._tabGestionActiva === "ciclo")    await guardarCicloConsumo();
        if (window._tabGestionActiva === "eliminar") confirmarEliminarInsumoSeleccionado();
    });
};

/** Guarda una nueva área con sus ubicaciones e insumos (Pestaña 1) */
async function guardarNuevaAreaGestion() {
    if (window.rolUsuarioActual !== "admin") {
        alert("⚠️ Tu usuario no tiene permiso para crear áreas nuevas. Contacta a un administrador.");
        return;
    }
    const nombreArea = document.getElementById("ga-nombre-area")?.value.trim().toUpperCase();
    const piso = document.getElementById("ga-piso")?.value;
    const gfh = document.getElementById("ga-gfh")?.value;
    const indicaciones = document.getElementById("ga-indicaciones")?.value.trim();

    if (!nombreArea || !piso || !gfh) {
        alert("⚠️ Completa el nombre del área, piso y GFH.");
        return;
    }

    const tarjetas = document.querySelectorAll(".ga-tarjeta-ubicacion");
    if (tarjetas.length === 0) {
        alert("⚠️ Agrega al menos una ubicación interna.");
        return;
    }

    const codigoManual = document.getElementById("ga-codigo-area")?.value.trim().toUpperCase();

    if (!window._codigoQrPendienteEscaneo && !codigoManual) {
        alert("⚠️ Escribe el código de área (el que está impreso en el QR físico de esta zona).");
        return;
    }

    if (codigoManual && !window._codigoQrPendienteEscaneo) {
        if (!window.esCodigoQrValido(codigoManual)) {
            alert(`⚠️ El código "${codigoManual}" no existe en la lista maestra del hospital.\n\nVerifica el QR físico pegado en la zona o consúltalo en los planos de la edificación.`);
            return;
        }
        const yaExiste = obtenerAreasUnicas().some(a => a.codigo_qr.toUpperCase() === codigoManual);
        if (yaExiste) {
            alert(`⚠️ El código "${codigoManual}" ya está en uso por otra área.\n\nUsa la pestaña "Añadir Insumo" si quieres agregar insumos a esa área existente.`);
            return;
        }
    }

    const codigoQrMacro = window._codigoQrPendienteEscaneo || codigoManual;
    const stampInicial = serverTimestamp();
    const promesas = [];
    let totalInsumos = 0;

    tarjetas.forEach(tarjeta => {
        const sububicacion = tarjeta.querySelector(".ga-input-sububicacion")?.value.trim().toUpperCase();
        const checks = tarjeta.querySelectorAll(".ga-chk-insumo:checked");
        if (!sububicacion || checks.length === 0) return;

        checks.forEach(chk => {
            totalInsumos++;
            const nuevoDoc = {
                codigo_qr: codigoQrMacro,
                nombre_area: nombreArea,
                piso: Number(piso),
                gfh: gfh,
                ubicacion_dentro_area: sububicacion,
                tipo_insumo: chk.value,
                porcentaje_actual: 100,
                estado_alerta: "Normal",
                novedad_operativa: "Normal",
                indicaciones_area: indicaciones,
                fecha_creacion: stampInicial,
                ultima_actualizacion: stampInicial,
                historial_seguimientos: [],
                ciclos_consumo: []
            };
            promesas.push(addDoc(collection(db, "areas_hospital"), nuevoDoc));
        });
    });

    if (totalInsumos === 0) {
        alert("⚠️ Debes seleccionar al menos un insumo y completar la ubicación.");
        return;
    }

    try {
        await Promise.all(promesas);
        alert(`✅ Área "${nombreArea}" creada con éxito.\nCódigo: ${codigoQrMacro}\n${totalInsumos} insumo(s) registrados.`);
        document.getElementById("modal-gestion-areas")?.remove();
        window._codigoQrPendienteEscaneo = null;
        // Recarga incremental: solo trae los documentos recién creados (unas pocas
        // lecturas), no los 1500 completos. cargarDatos() aquí costaba 1500 lecturas
        // extra por cada área creada.
        await sincronizarIncremental();
    } catch (err) {
        console.error("❌ Error creando área:", err);
        alert("Error al guardar el área en Firestore.");
    }
}

/** Añade nuevo(s) insumo(s) a un área existente (Pestaña 2) */
async function guardarInsumoAreaExistente() {
    if (window.rolUsuarioActual !== "admin") {
        alert("⚠️ Tu usuario no tiene permiso para añadir insumos nuevos. Contacta a un administrador.");
        return;
    }
    const codigoQr = document.getElementById("ai-area-select")?.value;
    const ubicacion = document.getElementById("ai-ubicacion")?.value.trim().toUpperCase();
    const porcentaje = Number(document.getElementById("ai-porcentaje")?.value ?? 100);
    const checks = document.querySelectorAll(".ai-chk-insumo:checked");

    if (!codigoQr) { alert("⚠️ Selecciona un área existente."); return; }
    if (!ubicacion) { alert("⚠️ Indica la ubicación interna del insumo."); return; }
    if (checks.length === 0) { alert("⚠️ Selecciona al menos un tipo de insumo."); return; }

    const areas = obtenerAreasUnicas();
    const area = areas.find(a => a.codigo_qr === codigoQr);
    if (!area) { alert("⚠️ No se encontró el área seleccionada."); return; }

    const stamp = serverTimestamp();
    const promesas = [];

    checks.forEach(chk => {
        const nuevoDoc = {
            codigo_qr: codigoQr,
            nombre_area: area.nombre_area,
            piso: area.piso,
            gfh: area.gfh,
            ubicacion_dentro_area: ubicacion,
            tipo_insumo: chk.value,
            porcentaje_actual: porcentaje,
            estado_alerta: "Normal",
            novedad_operativa: "Normal",
            indicaciones_area: "",
            fecha_creacion: stamp,
            ultima_actualizacion: stamp,
            historial_seguimientos: [],
            ciclos_consumo: []
        };
        promesas.push(addDoc(collection(db, "areas_hospital"), nuevoDoc));
    });

    try {
        await Promise.all(promesas);
        alert(`✅ ${promesas.length} insumo(s) añadido(s) a "${area.nombre_area}" en ${ubicacion}.`);
        document.getElementById("modal-gestion-areas")?.remove();
        // Recarga incremental: solo trae los documentos recién creados (unas pocas
        // lecturas), no los 1500 completos.
        await sincronizarIncremental();
    } catch (err) {
        console.error("❌ Error añadiendo insumo:", err);
        alert("Error al guardar el insumo en Firestore.");
    }
}

/** Registra un nuevo ciclo de consumo manual para un insumo (Pestaña 3) */
async function guardarCicloConsumo() {
    const insumoId = document.getElementById("rc-insumo-select")?.value;
    const diasInput = document.getElementById("rc-dias")?.value;
    const fechaInput = document.getElementById("rc-fecha")?.value;

    const dias = diasInput ? Number(diasInput) : null;
    const hayDias = diasInput !== "" && diasInput != null;
    const hayFecha = !!fechaInput;

    if (!insumoId) { alert("⚠️ Selecciona un insumo."); return; }
    if (hayDias && (!dias || dias <= 0)) { alert("⚠️ Indica una duración válida en días."); return; }
    if (!hayDias && !hayFecha) { alert("⚠️ Indica al menos un dato: la duración del ciclo o la fecha de último reemplazo."); return; }

    const payload = {};
    const mensajes = [];
    let cicloNuevo = null;
    let seguimientoNuevo = null;

    // ── Dato 1: duración del ciclo (independiente, alimenta el promedio de Insumos) ──
    if (hayDias) {
        const fechaCiclo = fechaInput
            ? new Date(fechaInput + "T00:00:00").toLocaleDateString("es-CO", { day: "2-digit", month: "2-digit", year: "numeric" })
            : new Date().toLocaleDateString("es-CO", { day: "2-digit", month: "2-digit", year: "numeric" });
        cicloNuevo = {
            dias: dias,
            fecha: fechaCiclo,
            fecha_registro: new Date().toISOString(),
            origen: "manual"
        };
        payload.ciclos_consumo = arrayUnion(cicloNuevo);
        mensajes.push(`ciclo de ${dias} día(s)`);
    }

    // ── Dato 2: fecha de último reemplazo (independiente, se registra como un seguimiento
    // al 100% de existencia en esa fecha, aunque sea pasada, para que aparezca en la
    // gráfica de historial de existencia del insumo — no toca el % actual vigente). ──
    if (hayFecha) {
        const fechaReemplazo = new Date(fechaInput + "T12:00:00"); // mediodía para evitar corrimientos de zona horaria
        const estadoCalculado = window.obtenerEstadoAlerta ? window.obtenerEstadoAlerta(100).texto : "Óptimo";
        seguimientoNuevo = {
            fecha: fechaReemplazo.toLocaleDateString('es-CO'),
            hora: fechaReemplazo.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', hour12: false }),
            fecha_iso: fechaReemplazo.toISOString(),
            porcentaje_actual: 100,
            estado_alerta: estadoCalculado,
            novedad: "Normal",
            origen: "reemplazo_manual"
        };
        payload.historial_seguimientos = arrayUnion(seguimientoNuevo);
        mensajes.push(`reemplazo del ${fechaReemplazo.toLocaleDateString("es-CO")}`);
    }

    // ultima_actualizacion: sincronizarIncremental() usa este campo para detectar qué
    // documentos cambiaron (where("ultima_actualizacion", ">", marca)); sin él, este
    // guardado quedaba "invisible" para la sincronización hasta recargar la página.
    payload.ultima_actualizacion = serverTimestamp();

    try {
        const docRef = doc(db, "areas_hospital", insumoId);
        await updateDoc(docRef, payload);
        alert(`✅ Registrado: ${mensajes.join(" y ")}.`);

        // Parchar la caché local AL INSTANTE con los mismos objetos que se acaban de
        // escribir, en vez de esperar a sincronizarIncremental() (que depende de que
        // "ultima_actualizacion" ya se haya propagado en el servidor — puede tardar
        // un instante y por eso el cambio no se veía hasta recargar la página).
        const insumoLocal = (window.misAreasHospital || []).find(i => i.id === insumoId);
        if (insumoLocal) {
            if (cicloNuevo) insumoLocal.ciclos_consumo = [...(insumoLocal.ciclos_consumo || []), cicloNuevo];
            if (seguimientoNuevo) insumoLocal.historial_seguimientos = [...(insumoLocal.historial_seguimientos || []), seguimientoNuevo];
            _guardarCacheLocal();
            refrescarUIConDatosActuales();
        }

        // En segundo plano, sincroniza con el servidor por si hubo cambios de otros
        // dispositivos (no bloquea el refresco inmediato de arriba).
        sincronizarIncremental();

        // Limpiar los campos para permitir registrar el siguiente ciclo/fecha
        const inputDias = document.getElementById("rc-dias");
        if (inputDias) inputDias.value = "";
        const inputFecha = document.getElementById("rc-fecha");
        if (inputFecha) inputFecha.value = "";

        // Refrescar el historial visible en el modal con los datos ya actualizados (UX: permite registrar varios seguidos sin cerrar el modal)
        const selectInsumo = document.getElementById("rc-insumo-select");
        if (selectInsumo && selectInsumo.value === insumoId) {
            selectInsumo.dispatchEvent(new Event("change"));
        }
    } catch (err) {
        console.error("❌ Error registrando ciclo:", err);
        alert("Error al guardar en Firestore.");
    }
}

/** Elimina un ciclo de consumo específico (botón "×" en el historial de la Pestaña 3).
 *  Se identifica el ciclo por su "fecha_registro" (timestamp ISO con milisegundos, único
 *  por registro), no por posición en el arreglo — así no hay riesgo de borrar el ciclo
 *  equivocado si la lista se reordena. Se reescribe el arreglo completo en vez de usar
 *  arrayRemove(), porque arrayRemove exige una coincidencia exacta de TODO el objeto. */
window.eliminarCicloRegistrado = async function(insumoId, fechaRegistro) {
    if (!fechaRegistro) {
        alert("⚠️ No se pudo identificar ese ciclo (falta su marca de tiempo). Actualiza la página e inténtalo de nuevo.");
        return;
    }
    const datos = window.misAreasHospital || [];
    const insumo = datos.find(i => i.id === insumoId);
    if (!insumo) { alert("⚠️ No se encontró el insumo. Puede que ya haya sido eliminado."); return; }

    const ciclosActuales = insumo.ciclos_consumo || [];
    const cicloAEliminar = ciclosActuales.find(c => c.fecha_registro === fechaRegistro);
    if (!cicloAEliminar) { alert("⚠️ Ese ciclo ya no existe (puede que ya lo hayan eliminado)."); return; }

    const confirmar = confirm(`¿Eliminar el ciclo de ${cicloAEliminar.dias} día(s) registrado el ${cicloAEliminar.fecha}?\n\nEsta acción no se puede deshacer.`);
    if (!confirmar) return;

    const nuevosCiclos = ciclosActuales.filter(c => c.fecha_registro !== fechaRegistro);

    try {
        await updateDoc(doc(db, "areas_hospital", insumoId), {
            ciclos_consumo: nuevosCiclos,
            ultima_actualizacion: serverTimestamp()
        });

        // Parchar la caché local AL INSTANTE (mismo motivo que en guardarCicloConsumo:
        // no depender de que sincronizarIncremental ya haya visto el nuevo timestamp).
        insumo.ciclos_consumo = nuevosCiclos;
        _guardarCacheLocal();
        refrescarUIConDatosActuales();

        // En segundo plano, por si hubo cambios de otros dispositivos.
        sincronizarIncremental();

        // Refrescar el historial visible en el modal con los datos ya actualizados
        const selectInsumo = document.getElementById("rc-insumo-select");
        if (selectInsumo && selectInsumo.value === insumoId) {
            selectInsumo.dispatchEvent(new Event("change"));
        }
    } catch (err) {
        console.error("❌ Error eliminando el ciclo:", err);
        alert("Error al eliminar el ciclo en Firestore.");
    }
};

/** Elimina un seguimiento puntual del historial de existencia (botón "×" dibujado sobre
 *  cada fecha en la gráfica "Historial de existencia"). Se identifica el seguimiento por
 *  su clave (ver claveSeguimiento), no por posición, para no borrar el equivocado si la
 *  lista cambió entre que se dibujó la gráfica y que se hizo clic. Se reescribe el arreglo
 *  completo en vez de arrayRemove(), por el mismo motivo que en eliminarCicloRegistrado. */
window.eliminarSeguimientoHistorial = async function(insumoId, clave) {
    if (window.rolUsuarioActual !== "admin") {
        alert("⚠️ Tu usuario no tiene permiso para eliminar seguimientos. Contacta a un administrador.");
        return;
    }
    if (!clave) {
        alert("⚠️ No se pudo identificar ese seguimiento. Actualiza la página e inténtalo de nuevo.");
        return;
    }
    const datos = window.misAreasHospital || [];
    const insumo = datos.find(i => i.id === insumoId);
    if (!insumo) { alert("⚠️ No se encontró el insumo. Puede que ya haya sido eliminado."); return; }

    const campo = Array.isArray(insumo.historial_seguimientos) ? "historial_seguimientos" : "seguimientos";
    const listaActual = insumo[campo] || [];
    const segAEliminar = listaActual.find(s => claveSeguimiento(s) === clave);
    if (!segAEliminar) { alert("⚠️ Ese seguimiento ya no existe (puede que ya lo hayan eliminado)."); return; }

    const confirmar = confirm(`¿Eliminar el seguimiento del ${segAEliminar.fecha || ""} ${segAEliminar.hora || ""} (${segAEliminar.porcentaje_actual ?? segAEliminar.porcentaje ?? "?"}%)?\n\nEsta acción no se puede deshacer y recalculará los ciclos del insumo.`);
    if (!confirmar) return;

    const nuevaLista = listaActual.filter(s => claveSeguimiento(s) !== clave);

    try {
        await updateDoc(doc(db, "areas_hospital", insumoId), {
            [campo]: nuevaLista,
            ultima_actualizacion: serverTimestamp()
        });

        // Parchar la caché local AL INSTANTE (mismo motivo que en eliminarCicloRegistrado).
        insumo[campo] = nuevaLista;
        _guardarCacheLocal();
        refrescarUIConDatosActuales();

        // Redibuja de inmediato la gráfica de este insumo con el punto ya quitado, sin
        // esperar a que refrescarUIConDatosActuales vuelva a montar el panel de detalle.
        renderizarGraficasInsumo(insumo);

        // En segundo plano, por si hubo cambios de otros dispositivos.
        sincronizarIncremental();
    } catch (err) {
        console.error("❌ Error eliminando el seguimiento:", err);
        alert("Error al eliminar el seguimiento en Firestore.");
    }
};

/** Valida la selección y muestra el modal de confirmación antes de eliminar un insumo (Pestaña 4) */
function confirmarEliminarInsumoSeleccionado() {
    const codigoQr = document.getElementById("el-area-select")?.value;
    const insumoId = document.getElementById("el-insumo-select")?.value;

    if (!codigoQr) { alert("⚠️ Selecciona un área."); return; }
    if (!insumoId) { alert("⚠️ Selecciona el insumo que deseas eliminar."); return; }

    const datos = window.misAreasHospital || [];
    const insumo = datos.find(i => i.id === insumoId);
    if (!insumo) { alert("⚠️ No se encontró el insumo seleccionado, puede que ya haya sido eliminado."); return; }

    const tipoLegible = window.obtenerTipoInsumoAgrupado ? window.obtenerTipoInsumoAgrupado(insumo.tipo_insumo) : insumo.tipo_insumo;

    document.getElementById("modal-confirmar-eliminar-insumo")?.remove();
    const dk = window._esOscuro !== false;
    const E = {
        caja:   dk ? "bg-[#141b2b] border-slate-700 text-slate-100" : "bg-white border-slate-200 text-slate-900",
        texto:  dk ? "text-slate-300" : "text-slate-700",
        recuadro: dk ? "bg-slate-950" : "bg-slate-100",
        nombre: dk ? "text-slate-100" : "text-slate-900",
        footer: dk ? "bg-slate-950 border-slate-800" : "bg-slate-50 border-slate-200",
        btnNo:  dk ? "bg-slate-800 border-slate-700 text-slate-300" : "bg-white border-slate-200 text-slate-500",
        scheme: dk ? "dark" : "light",
    };
    const modalHtml = `
        <div id="modal-confirmar-eliminar-insumo" class="fixed inset-0 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center z-[110] p-4" style="color-scheme:${E.scheme}">
            <div class="${E.caja} w-full max-w-sm rounded-2xl shadow-2xl border overflow-hidden">
                <div class="bg-red-600 text-white p-4 flex items-center gap-2">
                    <i data-lucide="trash-2" class="w-4 h-4 shrink-0"></i>
                    <h3 class="font-black text-sm uppercase tracking-wide">Eliminar insumo</h3>
                </div>
                <div class="p-5 space-y-3 text-xs ${E.texto}">
                    <p>Esta acción eliminará permanentemente el siguiente registro:</p>
                    <div class="${E.recuadro} rounded-lg p-3 space-y-1">
                        <p class="font-black ${E.nombre}">${tipoLegible}</p>
                        <p>${insumo.ubicacion_dentro_area || "Sin ubicación"} · ${insumo.nombre_area || codigoQr}</p>
                    </div>
                    <p class="font-bold text-red-500">Esta acción no se puede deshacer.</p>
                </div>
                <div class="${E.footer} px-4 py-3 border-t flex justify-end gap-2">
                    <button id="elim-confirmar-no" class="px-4 py-2 rounded-xl ${E.btnNo} border text-xs font-black uppercase cursor-pointer">Cancelar</button>
                    <button id="elim-confirmar-si" class="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-black uppercase cursor-pointer">Sí, eliminar</button>
                </div>
            </div>
        </div>`;
    document.body.insertAdjacentHTML("beforeend", modalHtml);
    if (window.lucide) window.lucide.createIcons();

    document.getElementById("elim-confirmar-no").onclick = () => document.getElementById("modal-confirmar-eliminar-insumo")?.remove();
    document.getElementById("elim-confirmar-si").onclick = async () => {
        document.getElementById("modal-confirmar-eliminar-insumo")?.remove();
        await eliminarInsumoDefinitivo(insumoId);
    };
}

/** Elimina el documento del insumo en Firestore y refresca la vista (Pestaña 4) */
/** Persiste en Firebase el estatus de una alerta (Pausada/Resuelta) para que
 *  sobreviva a una recarga de página — antes solo vivía en memoria (window._alertasGeneradas). */
window.actualizarEstatusAlertaFirebase = async (insumoId, cambios) => {
    try {
        await updateDoc(doc(db, "areas_hospital", insumoId), cambios);
    } catch (err) {
        console.error("❌ Error guardando el estatus de la alerta en Firebase:", err);
    }
};

async function eliminarInsumoDefinitivo(insumoId) {
    if (window.rolUsuarioActual !== "admin") {
        alert("⚠️ Tu usuario no tiene permiso para eliminar insumos. Contacta a un administrador.");
        return;
    }
    try {
        await deleteDoc(doc(db, "areas_hospital", insumoId));

        // Registrar el borrado (podando entradas de más de 48h) para que otros
        // dispositivos lo detecten en su próxima sincronización incremental,
        // sin necesitar una recarga completa de los 1500 documentos.
        try {
            const snapBorrados = await getDoc(refBorradosGlobal());
            const ahora = Date.now();
            const anteriores = snapBorrados.exists() ? (snapBorrados.data().items || []) : [];
            const vigentes = anteriores.filter(it => ahora - (it.fecha || 0) < VENTANA_BORRADOS_MS);
            vigentes.push({ id: insumoId, fecha: ahora });
            await setDoc(refBorradosGlobal(), { items: vigentes });
        } catch (errBorrado) {
            console.error("⚠️ No se pudo registrar el borrado para sincronización incremental:", errBorrado);
        }

        alert("✅ Insumo eliminado con éxito.");
        document.getElementById("modal-gestion-areas")?.remove();
        // Ya sabemos qué se borró: lo quitamos localmente sin gastar ninguna
        // lectura extra en este mismo dispositivo.
        window.misAreasHospital = (window.misAreasHospital || []).filter(item => item.id !== insumoId);
        _guardarCacheLocal();
        if (Array.isArray(window.rutaPersonalizadaIds) && window.rutaPersonalizadaIds.includes(insumoId)) {
            window.rutaPersonalizadaIds = window.rutaPersonalizadaIds.filter(id => id !== insumoId);
            guardarRutaPersonalizada();
        }
        refrescarUIConDatosActuales();
    } catch (err) {
        console.error("❌ Error eliminando insumo:", err);
        alert("Error al eliminar el insumo en Firestore.");
    }
}

// ── Conectar el botón "CREAR NUEVA AREA" existente al nuevo modal ──
document.addEventListener("DOMContentLoaded", () => {
    const btnPrincipal = document.getElementById("btn-accion-principal-dinamico");
    if (btnPrincipal) {
        btnPrincipal.addEventListener("click", () => window.abrirModalGestionAreas("crear"));
    }
});
