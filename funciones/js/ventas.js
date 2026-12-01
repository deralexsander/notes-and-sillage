// Lógica de la Planilla y Tabla Detallada de Ventas - Notes & Sillage
import {
  getSalesHistory,
  recordSale,
  updateSaleRow,
  updateMultipleSaleRows,
  updateFullSaleRow,
  updateSaleWithMultipleItems,
  deleteSaleRow,
  syncCustomerInfoToPastSales,
  getUnitFinancials,
  getCatalogPricingConfig,
  loadCatalogFromFirestore,
  loginWithEmail,
  logoutUser,
  onAuthStatusChange,
  getCurrentUser,
  getBalancesConfig,
  saveBalancesConfig,
  getGastos,
  saveGasto,
  deleteGasto,
  DEFAULT_BALANCES_CONFIG
} from "./firebase-config.js?v=20261201_order_notice";

let allSaleRows = [];
let catalogProducts = [];
let modalMode = "new"; // "new" | "edit"
let currentEditSaleId = null;
let currentEditCode = null;
let activeMissingProductItem = null;

const isSupplierGroupingEnabled = true;
try {
  localStorage.removeItem("notes_supplier_grouping");
  localStorage.removeItem("notes_sales_summary_view");
} catch (e) {}
let isUnpaidViewActive = false;
let currentBalancesConfig = { ...DEFAULT_BALANCES_CONFIG };
let currentExpenses = [];

// Renderizado seguro y resiliente de iconos Lucide con soporte de aliases para versiones cacheadas
export function ensureLucideIconsReady() {
  if (window.lucide && typeof window.lucide.createIcons === "function") {
    if (window.lucide.icons) {
      if (!window.lucide.icons.CheckCheck && window.lucide.icons.Check) {
        window.lucide.icons.CheckCheck = window.lucide.icons.Check;
      }
      if (!window.lucide.icons.Pencil && window.lucide.icons.Edit3) {
        window.lucide.icons.Pencil = window.lucide.icons.Edit3;
      } else if (!window.lucide.icons.Pencil && window.lucide.icons.Edit) {
        window.lucide.icons.Pencil = window.lucide.icons.Edit;
      }
      if (!window.lucide.icons.Layers && window.lucide.icons.Square) {
        window.lucide.icons.Layers = window.lucide.icons.Square;
      }
    }
    try {
      window.lucide.createIcons();
    } catch (e) {
      console.warn("Lucide createIcons warning:", e);
    }
  }
}
ensureLucideIconsReady();

// Carga y guardado persistente de lotes colapsados en el navegador (localStorage)
function getSavedCollapsedBatches() {
  try {
    const raw = localStorage.getItem("notes_collapsed_batches");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return new Set(parsed);
    }
  } catch (e) {}
  return new Set();
}

function persistCollapsedBatches() {
  try {
    localStorage.setItem("notes_collapsed_batches", JSON.stringify([...collapsedSupplierBatches]));
  } catch (e) {}
}

const collapsedSupplierBatches = getSavedCollapsedBatches();

// Control de lotes con Descuento de Proveedor los Martes (10%)
function getSavedTuesdayBatches() {
  try {
    const raw = localStorage.getItem("notes_tuesday_batches");
    return new Set(raw ? JSON.parse(raw) : ["2026-11-18", "2026-11-17"]);
  } catch (e) {
    return new Set(["2026-11-18", "2026-11-17"]);
  }
}

function persistTuesdayBatches() {
  try {
    localStorage.setItem("notes_tuesday_batches", JSON.stringify([...tuesdayBatches]));
  } catch (e) {}
}

const tuesdayBatches = getSavedTuesdayBatches();

// Control de descuento de Martes y overrides temporales en PENDIENTES (sin modificar catálogo ni ventas pasadas/futuras)
function getLocalTodayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function isTodayTuesday() {
  return new Date().getDay() === 2;
}

function isPendingTuesdayDiscountActive() {
  const today = getLocalTodayStr();
  try {
    const raw = localStorage.getItem("notes_pending_tuesday_mode");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.date === today && typeof parsed.active === "boolean") {
        return parsed.active;
      }
    }
  } catch (e) {}
  return isTodayTuesday();
}

function setPendingTuesdayDiscountActive(active) {
  try {
    localStorage.setItem("notes_pending_tuesday_mode", JSON.stringify({
      date: getLocalTodayStr(),
      active: Boolean(active)
    }));
  } catch (e) {}
}

function makePendingCostKey(saleId, code, size) {
  return `${saleId || ""}___${code || ""}___${size || ""}`;
}

function loadPendingCustomCostsMap() {
  const today = getLocalTodayStr();
  try {
    const raw = localStorage.getItem("notes_pending_custom_costs");
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const cleaned = {};
    Object.entries(parsed).forEach(([k, v]) => {
      if (v && v.date === today && typeof v.unitCost === "number") {
        cleaned[k] = v;
      }
    });
    return cleaned;
  } catch (e) {
    return {};
  }
}

function savePendingCustomCostsMap(mapObj) {
  try {
    localStorage.setItem("notes_pending_custom_costs", JSON.stringify(mapObj));
  } catch (e) {}
}

function getPendingCustomCost(saleId, code, size) {
  const mapObj = loadPendingCustomCostsMap();
  const exact = mapObj[makePendingCostKey(saleId, code, size)];
  if (exact && typeof exact.unitCost === "number") return exact.unitCost;
  const legacy = mapObj[makePendingCostKey(saleId, code, "")];
  return (legacy && typeof legacy.unitCost === "number") ? legacy.unitCost : null;
}

function setPendingCustomCost(saleId, code, size, unitCost) {
  const mapObj = loadPendingCustomCostsMap();
  mapObj[makePendingCostKey(saleId, code, size)] = {
    unitCost: Math.max(0, Math.round(Number(unitCost) || 0)),
    date: getLocalTodayStr()
  };
  savePendingCustomCostsMap(mapObj);
}

function clearPendingCustomCost(saleId, code, size) {
  const mapObj = loadPendingCustomCostsMap();
  delete mapObj[makePendingCostKey(saleId, code, size)];
  delete mapObj[makePendingCostKey(saleId, code, "")];
  savePendingCustomCostsMap(mapObj);
}

function isRowSupplierGiftOrCanje(row, effectiveUnitCost = null) {
  const nameLower = String(row.fragrance || row.name || "").toLowerCase();
  if (effectiveUnitCost !== null) {
    return effectiveUnitCost === 0;
  }
  return Boolean(
    row.esCostoCero ||
    Number(row.costo) === 0 ||
    nameLower.includes("[regalo]") ||
    nameLower.includes("[puntos]") ||
    nameLower.includes("[canje]")
  );
}

function getEffectivePendingFinancials(row, forceTuesday = null) {
  const qty = Math.max(1, Number(row.qty) || 1);
  const baseUnitCost = Math.round((Number(row.costo) || 0) / qty);
  const saleTotal = Number(row.precioVenta) || 0;
  const discountPct = getNumericConfigValue(currentBalancesConfig?.descuentoMartesPorcentaje, 10);
  const tuesdayActive = (forceTuesday !== null) ? Boolean(forceTuesday) : isPendingTuesdayDiscountActive();

  const customUnitCost = getPendingCustomCost(row.saleId, row.code, row.size);
  const hasCustomCost = customUnitCost !== null;

  let effectiveUnitCost = baseUnitCost;
  let costSource = "normal";

  if (hasCustomCost) {
    effectiveUnitCost = customUnitCost;
    costSource = effectiveUnitCost === 0 ? "gift" : "custom";
  } else if (baseUnitCost === 0 || isRowSupplierGiftOrCanje(row)) {
    effectiveUnitCost = 0;
    costSource = "gift";
  } else if (tuesdayActive) {
    effectiveUnitCost = Math.round(baseUnitCost * (1 - discountPct / 100));
    costSource = "tuesday";
  }

  const effectiveCosto = effectiveUnitCost * qty;
  const effectiveGanancia = Math.max(0, saleTotal - effectiveCosto);

  return {
    qty,
    baseUnitCost,
    baseCosto: baseUnitCost * qty,
    effectiveUnitCost,
    effectiveCosto,
    effectiveGanancia,
    costSource,
    hasCustomCost,
    tuesdayActive,
    discountPct
  };
}

// Definición exacta de los 6 Pedidos Proveedor Históricos de PEDIDOS.TXT
const HISTORICAL_SUPPLIER_BATCHES = [
  {
    key: "2026-10-05",
    cutoff: "2026-10-05",
    title: "Pedido #1 de Octubre — 05 de Octubre 2026",
    orderNum: 1
  },
  {
    key: "2026-10-08",
    cutoff: "2026-10-08",
    title: "Pedido #2 de Octubre — 08 de Octubre 2026",
    orderNum: 2
  },
  {
    key: "2026-10-19",
    cutoff: "2026-10-19",
    title: "Pedido #3 de Octubre — 19 de Octubre 2026 (Web #860036)",
    orderNum: 3
  },
  {
    key: "2026-10-23",
    cutoff: "2026-10-23",
    title: "Pedido #4 de Octubre — 23 de Octubre 2026 (Web #861233)",
    orderNum: 4
  },
  {
    key: "2026-10-31",
    cutoff: "2026-10-31",
    title: "Pedido #5 de Octubre — 31 de Octubre 2026 (Web #863113)",
    orderNum: 5
  },
  {
    key: "2026-11-08",
    cutoff: "2026-11-08",
    title: "Pedido #1 de Noviembre — 08 de Noviembre 2026 (Web #865454)",
    orderNum: 6
  }
];

const REMOVED_HISTORICAL_ADJUSTMENTS_KEY = "notes_removed_historical_adjustments_v1";

function getRemovedHistoricalAdjustments() {
  const raw = localStorage.getItem(REMOVED_HISTORICAL_ADJUSTMENTS_KEY);
  if (!raw) return new Set();
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error("La lista de ajustes históricos quitados no tiene un formato válido.");
  }
  return new Set(parsed.filter(id => typeof id === "string"));
}

function persistRemovedHistoricalAdjustments(ids) {
  localStorage.setItem(REMOVED_HISTORICAL_ADJUSTMENTS_KEY, JSON.stringify([...ids]));
}

function getHistoricalSupplierTotalPaid(batchKey) {
  if (!Array.isArray(window.HISTORIAL_PEDIDOS)) return null;

  const order = window.HISTORIAL_PEDIDOS.find(item => item.date === batchKey);
  return typeof order?.totalPaid === "number" && Number.isFinite(order.totalPaid)
    ? order.totalPaid
    : null;
}





// Monto de compra mayorista al proveedor
function getNumericConfigValue(val, fallback) {
  if (val === undefined || val === null || val === "") return fallback;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function getSupplierBatchTitle(dateStr) {
  if (!dateStr || dateStr === "ANTERIOR") return "Pedidos Anteriores / Sin fecha lote";

  const histMatch = HISTORICAL_SUPPLIER_BATCHES.find(b => b.key === dateStr);
  if (histMatch) return histMatch.title;

  const parts = dateStr.split("-");
  const monthNames = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
  let legibleDate = dateStr;
  if (parts.length === 3) {
    const day = parts[2].padStart(2, '0');
    const mIdx = parseInt(parts[1], 10) - 1;
    const year = parts[0];
    if (mIdx >= 0 && mIdx < 12) {
      legibleDate = `${day} de ${monthNames[mIdx]} ${year}`;
    }
  }

  if (window.HISTORIAL_PEDIDOS && Array.isArray(window.HISTORIAL_PEDIDOS)) {
    const match = window.HISTORIAL_PEDIDOS.find(o => o.date === dateStr || (o.date && o.date.startsWith(dateStr)));
    if (match) {
      return `${match.title} — ${legibleDate}`;
    }
  }

  return `Pedido Proveedor — ${legibleDate}`;
}

// Resuelve de manera exacta a qué lote de proveedor pertenece cada fila de venta
function resolveSupplierBatch(row) {
  const slug = getStatusSlug(row.estado);
  const hasSupplierBatch = Boolean(row.fechaPedidoProveedor || row.idPedidoProveedor);
  if (
    slug === "pendiente" || slug === "encarrito" || slug === "faltante" ||
    (slug === "cancelado" && !hasSupplierBatch)
  ) {
    return { isPending: true, batchKey: "PENDIENTE", title: "PENDIENTES" };
  }
  if (slug === "cancelado" && row.fechaPedidoProveedor) {
    const assignedDate = row.fechaPedidoProveedor;
    const histMatch = HISTORICAL_SUPPLIER_BATCHES.find(b => b.key === assignedDate);
    return {
      isPending: false,
      batchKey: histMatch ? histMatch.key : assignedDate,
      title: histMatch ? histMatch.title : getSupplierBatchTitle(assignedDate)
    };
  }

  // "ANTERIOR" es una etiqueta heredada, no un lote; asignar esas ventas por su fecha real.
  const customDate = String(row.fechaPedidoProveedor || "").trim();
  if (customDate && customDate.toUpperCase() !== "ANTERIOR") {
    const histMatch = HISTORICAL_SUPPLIER_BATCHES.find(b => b.key === customDate);
    if (histMatch) {
      return { isPending: false, batchKey: histMatch.key, title: histMatch.title };
    }
    return { isPending: false, batchKey: customDate, title: getSupplierBatchTitle(customDate) };
  }

  // Obtener fecha de la venta en formato YYYY-MM-DD
  let dateStr = "";
  if (row.fechaISO) {
    dateStr = row.fechaISO.slice(0, 10);
  } else if (row.createdAtDate && row.createdAtDate.toISOString) {
    dateStr = row.createdAtDate.toISOString().slice(0, 10);
  } else if (row.fecha) {
    const cleaned = String(row.fecha).replace(/\//g, "-");
    const parts = cleaned.split("-");
    if (parts.length === 3 && parts[2].length === 4) {
      dateStr = `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
    } else {
      dateStr = cleaned.slice(0, 10);
    }
  }

  // 1. Las ventas históricas (hasta el 08-11-2026) pertenecen SIEMPRE a uno de los 6 pedidos oficiales de PEDIDOS.TXT
  if (dateStr && dateStr <= "2026-11-08") {
    for (const b of HISTORICAL_SUPPLIER_BATCHES) {
      if (dateStr <= b.cutoff) {
        return { isPending: false, batchKey: b.key, title: b.title };
      }
    }
  }

  // Ventas posteriores al 08-11-2026 que ya están en pedido/entregado pero sin lote explícito
  if (dateStr) {
    return { isPending: false, batchKey: dateStr, title: getSupplierBatchTitle(dateStr) };
  }

  // Por defecto, si no tiene fecha ni lote y está pendiente
  return { isPending: true, batchKey: "PENDIENTE", title: "PENDIENTES" };
}

// Elementos del DOM
const tableBody = document.getElementById("salesTableBody");
const emptyState = document.getElementById("tableEmptyState");
const tableEmptyStateDesc = document.getElementById("tableEmptyStateDesc");
const tableEmptyStateSuggestion = document.getElementById("tableEmptyStateSuggestion");
const searchSuggestionBanner = document.getElementById("searchSuggestionBanner");
const searchInput = document.getElementById("searchInput");
const btnClearSearch = document.getElementById("btnClearSearch");
const btnExportCSV = document.getElementById("btnExportCSV");
const toastNotification = document.getElementById("toastNotification");
const toastMessage = document.getElementById("toastMessage");

// KPIs
const kpiTotalVenta = document.getElementById("kpiTotalVenta");
const kpiTotalGanancia = document.getElementById("kpiTotalGanancia");
const kpiTotalCosto = document.getElementById("kpiTotalCosto");
const kpiTotalUnidades = document.getElementById("kpiTotalUnidades");
const kpiMargenMedio = document.getElementById("kpiMargenMedio");
const kpiFilasMostradas = document.getElementById("kpiFilasMostradas");

// Modal Nueva Venta / Editar Venta
const modalNewSale = document.getElementById("modalNewSale");
const modalSaleTitle = document.getElementById("modalSaleTitle");
const modalSaleCodeBadge = document.getElementById("modalSaleCodeBadge");
const btnNewManualSale = document.getElementById("btnNewManualSale");
const newSaleForm = document.getElementById("newSaleForm");
const manualDate = document.getElementById("manualDate");
const manualCustomerName = document.getElementById("manualCustomerName");
const manualCustomerPhone = document.getElementById("manualCustomerPhone");
const manualInstitution = document.getElementById("manualInstitution");
const manualProductSearch = document.getElementById("manualProductSearch");
const manualProductMatchBadge = document.getElementById("manualProductMatchBadge");
const manualProductSelect = document.getElementById("manualProductSelect");
const manualSizeSelect = document.getElementById("manualSizeSelect");
const manualQty = document.getElementById("manualQty");
const manualStatus = document.getElementById("manualStatus");
const manualConfirmed = document.getElementById("manualConfirmed");
const manualUnitPrice = document.getElementById("manualUnitPrice");
const manualUnitCost = document.getElementById("manualUnitCost");
const btnSetAtCost = document.getElementById("btnSetAtCost");
const btnSetZeroCost = document.getElementById("btnSetZeroCost");
const btnSetClientGift = document.getElementById("btnSetClientGift");
const btnResetCost = document.getElementById("btnResetCost");
const calcUnitPrice = document.getElementById("calcUnitPrice");
const calcTotalPrice = document.getElementById("calcTotalPrice");
const calcTotalCost = document.getElementById("calcTotalCost");
const calcTotalProfit = document.getElementById("calcTotalProfit");
const btnDeleteInModal = document.getElementById("btnDeleteInModal");
const btnSubmitModal = document.getElementById("btnSubmitModal");
const btnAddProductToOrder = document.getElementById("btnAddProductToOrder");
const newOrderProductsPanel = document.getElementById("newOrderProductsPanel");
const newOrderProductsList = document.getElementById("newOrderProductsList");
let newOrderItems = [];

let toastTimeout = null;
function showToast(msg) {
  if (toastTimeout) clearTimeout(toastTimeout);
  toastMessage.textContent = msg;
  toastNotification.hidden = false;
  toastTimeout = setTimeout(() => {
    toastNotification.hidden = true;
  }, 2500);
}

function formatCLP(num) {
  return `$${Number(num || 0).toLocaleString("es-CL")}`;
}

// Comprobar si dos filas de venta pertenecen exactamente al mismo cliente
function isSameCustomer(r1, r2) {
  if (!r1 || !r2) return false;
  if (r1 === r2) return true;

  const name1 = normalizeCustomerName(r1.clientName);
  const name2 = normalizeCustomerName(r2.clientName);

  // Si ambos tienen nombres válidos y no coinciden, NO son el mismo cliente
  if (name1 && name2 && name1 !== "cliente" && name2 !== "cliente") {
    if (name1 !== name2) {
      return false;
    }
  }

  // 1. Mismo saleId (pertenecen a la misma venta registrada en Firestore)
  if (r1.saleId && r2.saleId && r1.saleId === r2.saleId) {
    return true;
  }

  // 2. Coincidencia por teléfono (si ambos tienen dígitos válidos y no es el teléfono del vendedor)
  const phone1 = (r1.clientPhone || "").replace(/[^0-9]/g, "");
  const phone2 = (r2.clientPhone || "").replace(/[^0-9]/g, "");
  const ownerTail = "68787862"; // Teléfono del dueño / vendedor por defecto de la tienda

  if (phone1.length >= 8 && phone2.length >= 8) {
    const tail1 = phone1.slice(-8);
    const tail2 = phone2.slice(-8);

    // Si el teléfono es el del vendedor, solo agrupar si el nombre coincide exactamente
    if (tail1 === ownerTail || tail2 === ownerTail) {
      return name1 && name2 && name1 === name2;
    }

    if (tail1 === tail2) {
      return true;
    }
  }

  // 3. Coincidencia por nombre normalizado
  if (name1 && name2 && name1 !== "cliente" && name1.length >= 3) {
    return name1 === name2;
  }

  return false;
}

// Obtener todas las líneas de pedidos entregados y sin pagar del mismo cliente
function getCustomerUnpaidOrders(targetRow) {
  if (!targetRow) return [];
  const pool = Array.isArray(allSaleRows) && allSaleRows.length > 0 ? allSaleRows : [targetRow];

  let matches = pool.filter(r => {
    const isUnpaidDelivered = !r.pagado && (r.estado || "").toLowerCase().trim() === "entregado";
    return isUnpaidDelivered && isSameCustomer(r, targetRow);
  });

  if (matches.length === 0 && !targetRow.pagado && (targetRow.estado || "").toLowerCase().trim() === "entregado") {
    matches = [targetRow];
  }

  // Eliminar posibles referencias duplicadas
  const seen = new Set();
  const uniqueMatches = [];
  matches.forEach(m => {
    const key = `${m.saleId || ""}_${m.code || ""}_${m.fragrance || ""}_${m.size || ""}_${m.precioVenta || 0}`;
    if (!seen.has(key)) {
      seen.add(key);
      uniqueMatches.push(m);
    }
  });

  return uniqueMatches;
}

function buildPaymentReminderText(row, unpaidList) {
  const bank = currentBalancesConfig?.datosBancarios || DEFAULT_BALANCES_CONFIG.datosBancarios;
  const firstName = (row.clientName || "Estimado/a").trim().split(" ")[0];
  const unpaidOrders = (unpaidList && unpaidList.length > 0) ? unpaidList : getCustomerUnpaidOrders(row);

  if (unpaidOrders.length <= 1) {
    const target = unpaidOrders[0] || row;
    const totalStr = formatCLP(target.precioVenta || 0);
    const codeStr = (target.code && target.code !== "-") ? `[${target.code}] ` : "";
    const sizeStr = target.size ? ` (${target.size})` : "";
    const qtyStr = (target.qty && target.qty > 1) ? ` x${target.qty}` : "";
    const perfumeInfo = target.fragrance ? `• ${codeStr}${target.fragrance}${sizeStr}${qtyStr}` : "• Tu pedido de perfume";

    return `¡Hola ${firstName}! Te saludamos de Notes & Sillage.

Te escribimos con mucho agrado respecto a tu pedido entregado:
${perfumeInfo}

El total pendiente de transferencia es: ${totalStr}

Puedes transferir directamente a los siguientes datos de cuenta:
Banco / Billetera: ${bank.banco}
Tipo de cuenta: ${bank.tipoCuenta}
N° de cuenta: ${bank.numeroCuenta}
Titular: ${bank.titular}
RUT: ${bank.rut}
Correo: ${bank.email}

Una vez realizada la transferencia, por favor envíanos el comprobante por este medio. ¡Muchas gracias por tu preferencia y que disfrutes muchísimo tu perfume!`;
  }

  // Si hay 2 o más pedidos sin pagar: resumen agrupado y total acumulado
  const grandTotal = unpaidOrders.reduce((sum, item) => sum + (Number(item.precioVenta) || 0), 0);
  const totalUnits = unpaidOrders.reduce((sum, item) => sum + (Number(item.qty) || 1), 0);
  const totalStr = formatCLP(grandTotal);

  const linesList = unpaidOrders.map(item => {
    const codeStr = (item.code && item.code !== "-") ? `[${item.code}] ` : "";
    const sizeStr = item.size ? ` (${item.size})` : "";
    const qtyStr = (item.qty && item.qty > 1) ? ` x${item.qty}` : "";
    const priceStr = formatCLP(item.precioVenta || 0);
    return `• ${codeStr}${item.fragrance}${sizeStr}${qtyStr} — ${priceStr}`;
  }).join("\n");

  const countLabel = totalUnits > unpaidOrders.length
    ? `${unpaidOrders.length} pedidos (${totalUnits} perfumes)`
    : `${unpaidOrders.length} pedidos`;

  return `¡Hola ${firstName}! Te saludamos de Notes & Sillage.

Te escribimos con mucho agrado respecto a tus pedidos entregados pendientes de pago (${countLabel}):
${linesList}

El total acumulado a transferir es: ${totalStr}

Puedes transferir directamente a los siguientes datos de cuenta:
Banco / Billetera: ${bank.banco}
Tipo de cuenta: ${bank.tipoCuenta}
N° de cuenta: ${bank.numeroCuenta}
Titular: ${bank.titular}
RUT: ${bank.rut}
Correo: ${bank.email}

Una vez realizada la transferencia, por favor envíanos el comprobante por este medio. ¡Muchas gracias por tu preferencia y que disfrutes muchísimo tus perfumes!`;
}

function formatWaDigits(phone) {
  if (!phone) return "";
  const digits = String(phone).replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("56") && digits.length >= 11) return digits;
  if (digits.length === 9 && digits.startsWith("9")) return "56" + digits;
  if (digits.length === 8) return "569" + digits;
  return digits;
}

function getMissingAlternativePrice(product, size) {
  if (!product) return 0;
  return calculateItemPricing(product.code, size || "100 ml", product).unitPrice;
}

function getMissingAlternativeOptions(originalSize) {
  const size = String(originalSize || "").replace(/\s+/g, "").toLowerCase();
  if (size === "50ml") return ["20 ml", "100 ml"];
  if (size === "20ml") return ["50 ml", "100 ml"];
  if (size === "100ml") return ["20 ml", "50 ml"];
  return ["20 ml", "50 ml", "100 ml"].filter(option => option.replace(/\s+/g, "").toLowerCase() !== size);
}

function populateMissingAlternativeSelect(select, options, originalCode, preferredIndex) {
  if (!select) return;
  select.innerHTML = options.map((size, index) =>
    `<option value="${escapeAttr(size)}" ${index === preferredIndex ? "selected" : ""}>${escapeAttr(size)}</option>`
  ).join("");
  updateMissingAlternativePrice(select);
}

function getSelectedMissingAlternative(selectId) {
  const select = document.getElementById(selectId);
  if (!select) return null;
  return select.value || null;
}

function updateMissingAlternativePrice(select) {
  if (!select || !activeMissingProductItem) return;
  const product = catalogProducts.find(p =>
    p.code === activeMissingProductItem.code ||
    p.id === activeMissingProductItem.code
  ) || getAllAvailableProducts().find(p => p.code === activeMissingProductItem.code);
  const price = getMissingAlternativePrice(product, select.value || "100 ml");
  const priceEl = document.getElementById(select.id === "missingProductAlternative1" ? "missingProductAlternative1Price" : "missingProductAlternative2Price");
  if (priceEl) priceEl.textContent = formatCLP(price);
}

function openMissingProductModal(targetItem) {
  if (!targetItem) return;
  activeMissingProductItem = targetItem;

  const modal = document.getElementById("modalMissingProduct");
  const originalEl = document.getElementById("missingProductOriginal");
  const clientEl = document.getElementById("missingProductClient");
  const firstRow = targetItem.rows[0] || {};

  if (originalEl) {
    originalEl.textContent = `[${targetItem.code}] ${targetItem.fragrance} (${targetItem.size || "100 ml"})`;
  }
  if (clientEl) {
    clientEl.textContent = firstRow.clientName || "Cliente";
  }

  const alternatives = getMissingAlternativeOptions(targetItem.size);
  populateMissingAlternativeSelect(document.getElementById("missingProductAlternative1"), alternatives, targetItem.code, 0);
  populateMissingAlternativeSelect(document.getElementById("missingProductAlternative2"), alternatives, targetItem.code, 1);

  document.querySelectorAll('input[name="missingProductResponse"]').forEach(radio => {
    radio.checked = false;
  });

  if (modal) {
    modal.hidden = false;
  }
  ensureLucideIconsReady();
}

function closeMissingProductModal() {
  const modal = document.getElementById("modalMissingProduct");
  if (modal) modal.hidden = true;
  activeMissingProductItem = null;
}

function buildMissingProductMessage(targetItem, alt1, alt2) {
  const firstRow = targetItem.rows[0] || {};
  const rawName = String(firstRow.clientName || "").trim();
  const firstName = rawName && rawName.toLowerCase() !== "cliente" ? rawName.split(" ")[0] : "";
  const greeting = firstName ? `¡Hola ${firstName}!` : "¡Hola!";
  const size = targetItem.size || "100 ml";
  const product = catalogProducts.find(p =>
    p.code === targetItem.code || p.id === targetItem.code
  ) || getAllAvailableProducts().find(p => p.code === targetItem.code);
  const alt1Price = getMissingAlternativePrice(product, alt1);
  const alt2Price = getMissingAlternativePrice(product, alt2);

  return `${greeting}

Te escribimos de Notes & Sillage con mucha pena: el perfume [${targetItem.code}] ${targetItem.fragrance} (${size}) se encuentra agotado al hacer el pedido.

Para que puedas elegir, tenemos estas opciones:
1. [${targetItem.code}] ${targetItem.fragrance} (${alt1 || "20 ml"}) — ${formatCLP(alt1Price)}
2. [${targetItem.code}] ${targetItem.fragrance} (${alt2 || "50 ml"}) — ${formatCLP(alt2Price)}
3. Cancelar el pedido
4. Dejarlo para el próximo pedido

Responde con 1, 2, 3 o 4. Si no recibimos respuesta, el perfume quedará automáticamente marcado como Faltante para el próximo pedido.

Gracias por tu preferencia`;
}

["missingProductAlternative1", "missingProductAlternative2"].forEach(id => {
  const select = document.getElementById(id);
  if (select) {
    select.addEventListener("change", () => updateMissingAlternativePrice(select));
  }
});

document.addEventListener("click", event => {
  if (event.target.closest('[data-action="close-missing-product-modal"]')) {
    closeMissingProductModal();
  }
});

document.getElementById("btnSendMissingProductWhatsApp")?.addEventListener("click", async () => {
  if (!activeMissingProductItem) return;
  const firstRow = activeMissingProductItem.rows[0];
  const phone = firstRow?.clientPhone || "";
  const waDigits = formatWaDigits(phone);
  if (!waDigits) {
    showToast("Este pedido no tiene un teléfono de WhatsApp registrado");
    return;
  }

  const alt1 = getSelectedMissingAlternative("missingProductAlternative1");
  const alt2 = getSelectedMissingAlternative("missingProductAlternative2");
  const message = buildMissingProductMessage(activeMissingProductItem, alt1, alt2);
  const url = `https://wa.me/${waDigits}?text=${encodeURIComponent(message)}`;

  const now = new Date().toISOString();
  activeMissingProductItem.rows.forEach(r => {
    r.avisoFaltanteEnviado = true;
    r.fechaAvisoFaltante = now;
  });

  await updateMultipleSaleRows(activeMissingProductItem.rows.map(r => ({
    saleId: r.saleId,
    code: r.code,
    size: r.size,
    changes: {
      estado: "Faltante",
      avisoFaltanteEnviado: true,
      fechaAvisoFaltante: now
    }
  }))).catch(console.warn);

  window.open(url, "_blank", "noopener,noreferrer");
  showToast("Consulta enviada o abierta en WhatsApp ✓");
});

document.getElementById("btnSaveMissingProductResponse")?.addEventListener("click", async () => {
  if (!activeMissingProductItem) return;
  const selected = document.querySelector('input[name="missingProductResponse"]:checked');
  if (!selected) {
    showToast("Selecciona la respuesta del cliente");
    return;
  }

  const alt1 = getSelectedMissingAlternative("missingProductAlternative1");
  const alt2 = getSelectedMissingAlternative("missingProductAlternative2");
  const response = selected.value;
  const now = new Date().toISOString();
  let responseLabel = "Dejar para próximo pedido";
  let nextStatus = "Faltante";
  let chosenAlternative = null;

  if (response === "alternative1") {
    responseLabel = "Comprar alternativa 1";
    nextStatus = "Pendiente";
    chosenAlternative = alt1;
  } else if (response === "alternative2") {
    responseLabel = "Comprar alternativa 2";
    nextStatus = "Pendiente";
    chosenAlternative = alt2;
  } else if (response === "cancel") {
    responseLabel = "Pedido cancelado";
    nextStatus = "Cancelado";
  }

  const rowUpdates = activeMissingProductItem.rows.map(r => {
    const baseChanges = {
      estado: nextStatus,
      respuestaFaltante: response,
      respuestaFaltanteTexto: responseLabel,
      fechaRespuestaFaltante: now
    };

    if (chosenAlternative) {
      const originalSize = r.size || "100 ml";
      const product = catalogProducts.find(p =>
        p.code === r.code || p.id === r.code
      ) || getAllAvailableProducts().find(p => p.code === r.code);
      const pricing = calculateItemPricing(r.code, chosenAlternative, product);
      r.size = chosenAlternative;
      r.estado = nextStatus;
      r.precioVenta = pricing.unitPrice * r.qty;
      r.costo = pricing.unitCost * r.qty;
      r.ganancia = Math.max(0, pricing.unitProfit * r.qty);
      r.respuestaFaltante = response;
      r.fechaRespuestaFaltante = now;
      r.alternativaFaltanteDesde = originalSize;
      r.alternativaFaltanteSize = chosenAlternative;

      Object.assign(baseChanges, {
        size: chosenAlternative,
        unitPrice: pricing.unitPrice,
        unitCost: pricing.unitCost,
        unitProfit: pricing.unitProfit,
        alternativaFaltanteSize: chosenAlternative,
        alternativaFaltantePrecio: pricing.unitPrice,
        alternativaFaltanteDesde: originalSize
      });
    }

    return {
      saleId: r.saleId,
      code: r.code,
      size: chosenAlternative ? r.alternativaFaltanteDesde || r.size : r.size,
      changes: baseChanges
    };
  });

  try {
    await updateMultipleSaleRows(rowUpdates);
    renderSupplierBatchModal(false);
    applyFilters();
    showToast(`Respuesta registrada: ${responseLabel} ✓`);
    closeMissingProductModal();
  } catch (err) {
    alert("Error al guardar la respuesta del faltante: " + err.message);
  }
});

// Obtener todas las líneas de pedidos recepcionados del mismo cliente
function getCustomerReceivedOrders(targetRow) {
  if (!targetRow) return [];
  const pool = Array.isArray(allSaleRows) && allSaleRows.length > 0 ? allSaleRows : [targetRow];

  let matches = pool.filter(r => {
    const isReceived = getStatusSlug(r.estado) === "recepcionado";
    return isReceived && isSameCustomer(r, targetRow);
  });

  if (matches.length === 0 && getStatusSlug(targetRow.estado) === "recepcionado") {
    matches = [targetRow];
  }

  // Si targetRow es fused y contiene items recepcionados
  if (targetRow.isFused && Array.isArray(targetRow.items)) {
    targetRow.items.forEach(it => {
      if (getStatusSlug(it.estado) === "recepcionado") {
        if (!matches.some(m => m.saleId === it.saleId && m.code === it.code)) {
          matches.push({ ...targetRow, ...it });
        }
      }
    });
  }

  // Eliminar duplicados
  const seen = new Set();
  const uniqueMatches = [];
  matches.forEach(m => {
    const key = `${m.saleId || ""}_${m.code || ""}_${m.fragrance || ""}_${m.size || ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      uniqueMatches.push(m);
    }
  });

  return uniqueMatches;
}

function getCustomerOrderedOrders(targetRow) {
  if (!targetRow) return [];
  const pool = Array.isArray(allSaleRows) && allSaleRows.length > 0 ? allSaleRows : [targetRow];
  let matches = pool.filter(r =>
    getStatusSlug(r.estado) === "pedido" && isSameCustomer(r, targetRow)
  );

  if (matches.length === 0 && getStatusSlug(targetRow.estado) === "pedido") {
    matches = [targetRow];
  }

  if (targetRow.isFused && Array.isArray(targetRow.items)) {
    targetRow.items.forEach(item => {
      if (getStatusSlug(item.estado) === "pedido" &&
        !matches.some(match => match.saleId === item.saleId && match.code === item.code)) {
        matches.push({ ...targetRow, ...item });
      }
    });
  }

  const seen = new Set();
  return matches.filter(item => {
    const key = `${item.saleId || ""}_${item.code || ""}_${item.fragrance || ""}_${item.size || ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Construir texto de notificación de pedido recepcionado para WhatsApp
function buildReceivedOrderMessage(row, receivedList) {
  const rawName = (row.clientName || "").trim();
  const firstName = (rawName && rawName.toLowerCase() !== "cliente") ? rawName.split(" ")[0] : "";
  const greeting = firstName
    ? `¡Hola ${firstName}! Te saludamos de Notes & Sillage.`
    : `¡Hola! Te saludamos de Notes & Sillage.`;

  const list = (receivedList && receivedList.length > 0) ? receivedList : getCustomerReceivedOrders(row);

  if (list.length <= 1) {
    const target = list[0] || row;
    const codeStr = (target.code && target.code !== "-") ? `[${target.code}] ` : "";
    const sizeStr = target.size ? ` (${target.size})` : "";
    const qtyStr = (target.qty && target.qty > 1) ? ` x${target.qty}` : "";
    const perfumeInfo = target.fragrance ? `• ${codeStr}${target.fragrance}${sizeStr}${qtyStr}` : "• Tu perfume solicitado";

    return `${greeting}

Te escribimos con mucho agrado para informarte que tu pedido ya está recepcionado:
${perfumeInfo}

En el transcurso de la semana nos pondremos en contacto contigo para su entrega. ¡Muchas gracias por tu preferencia!`;
  }

  // Si hay 2 o más pedidos recepcionados del cliente: detalle agrupado
  const linesList = list.map(item => {
    const codeStr = (item.code && item.code !== "-") ? `[${item.code}] ` : "";
    const sizeStr = item.size ? ` (${item.size})` : "";
    const qtyStr = (item.qty && item.qty > 1) ? ` x${item.qty}` : "";
    return `• ${codeStr}${item.fragrance}${sizeStr}${qtyStr}`;
  }).join("\n");

  return `${greeting}

Te escribimos con mucho agrado para informarte que tus pedidos ya están recepcionados:
${linesList}

En el transcurso de la semana nos pondremos en contacto contigo para su entrega. ¡Muchas gracias por tu preferencia!`;
}

function buildOrderedOrderMessage(row, orderedList) {
  const rawName = (row.clientName || "").trim();
  const firstName = (rawName && rawName.toLowerCase() !== "cliente") ? rawName.split(" ")[0] : "";
  const greeting = firstName
    ? `¡Hola ${firstName}! Te saludamos de Notes & Sillage.`
    : `¡Hola! Te saludamos de Notes & Sillage.`;
  const list = (orderedList && orderedList.length > 0) ? orderedList : getCustomerOrderedOrders(row);
  const linesList = list.map(item => {
    const codeStr = (item.code && item.code !== "-") ? `[${item.code}] ` : "";
    const sizeStr = item.size ? ` (${item.size})` : "";
    const qtyStr = (item.qty && item.qty > 1) ? ` x${item.qty}` : "";
    return `• ${codeStr}${item.fragrance || "Perfume solicitado"}${sizeStr}${qtyStr}`;
  }).join("\n");
  const orderLabel = list.length > 1 ? "Tus pedidos ya fueron solicitados" : "Tu pedido ya fue solicitado";

  return `${greeting}

${orderLabel} exitosamente al proveedor. Este es el resumen:
${linesList || "• Tu perfume solicitado"}

Te mantendremos al tanto cuando lo tengamos en recepción. ¡Muchas gracias por tu preferencia!`;
}

// Verificar y guardar si ya se envió el aviso de recepción
function isItemReceivedNoticeSent(item) {
  if (!item) return false;
  if (item.avisoRecepcionEnviado === true) return true;
  if (item.saleId && item.code) {
    const key = `notes_wa_received_sent_${item.saleId}_${item.code}`;
    try {
      if (localStorage.getItem(key) === "true") return true;
    } catch (e) {}
  }
  return false;
}

function setItemReceivedNoticeSent(item, sent = true) {
  if (!item) return;
  item.avisoRecepcionEnviado = sent;
  if (Array.isArray(allSaleRows)) {
    allSaleRows.forEach(r => {
      if (item.saleId && item.code && r.saleId === item.saleId && r.code === item.code) {
        r.avisoRecepcionEnviado = sent;
      }
    });
  }
  if (item.saleId && item.code) {
    const key = `notes_wa_received_sent_${item.saleId}_${item.code}`;
    try {
      if (sent) {
        localStorage.setItem(key, "true");
      } else {
        localStorage.removeItem(key);
      }
    } catch (e) {}
  }
}

function isItemOrderNoticeSent(item) {
  if (!item) return false;
  if (typeof item.avisoPedidoEnviado === "boolean") return item.avisoPedidoEnviado;
  if (item.saleId && item.code) {
    const key = `notes_wa_ordered_sent_${item.saleId}_${item.code}`;
    try {
      if (localStorage.getItem(key) === "true") return true;
    } catch (e) {}
  }
  return false;
}

function setItemOrderNoticeSent(item, sent = true) {
  if (!item) return;
  item.avisoPedidoEnviado = sent;
  if (Array.isArray(allSaleRows)) {
    allSaleRows.forEach(row => {
      if (item.saleId && item.code && row.saleId === item.saleId && row.code === item.code) {
        row.avisoPedidoEnviado = sent;
      }
    });
  }
  if (item.saleId && item.code) {
    const key = `notes_wa_ordered_sent_${item.saleId}_${item.code}`;
    try {
      if (sent) {
        localStorage.setItem(key, "true");
      } else {
        localStorage.removeItem(key);
      }
    } catch (e) {}
  }
}

function isRowReceivedNoticeSent(row) {
  if (!row) return false;
  if (Array.isArray(row.items) && row.items.length > 0) {
    const received = row.items.filter(it => getStatusSlug(it.estado) === "recepcionado");
    if (received.length > 0) {
      return received.every(it => isItemReceivedNoticeSent(it));
    }
  }
  const custReceived = getCustomerReceivedOrders(row);
  if (custReceived.length > 0) {
    return custReceived.every(it => isItemReceivedNoticeSent(it));
  }
  return isItemReceivedNoticeSent(row);
}

function isRowOrderNoticeSent(row) {
  if (!row) return false;
  const customerOrders = getCustomerOrderedOrders(row);
  if (customerOrders.length > 0) {
    return customerOrders.every(item => isItemOrderNoticeSent(item));
  }
  return isItemOrderNoticeSent(row);
}

function renderPhoneCell(phone, row) {
  if (!phone || !phone.trim()) {
    return `<span class="phone-empty">-</span>`;
  }
  const cleanDigits = phone.replace(/[^0-9]/g, "");
  const shortDisplay = phone.replace(/^\+56\s*/, "");
  if (!cleanDigits || cleanDigits.length < 8) {
    return `<span class="phone-text">${shortDisplay}</span>`;
  }

  const waDigits = formatWaDigits(phone);
  const statusSlug = getStatusSlug(row?.estado);

  // 1. Caso Pedidos Entregados Pendientes de Pago (Botón Rojo Cobranza)
  const isDeliveredAndUnpaid = row && !row.pagado && statusSlug === "entregado";
  if (isDeliveredAndUnpaid) {
    const unpaidOrders = getCustomerUnpaidOrders(row);
    const reminderText = buildPaymentReminderText(row, unpaidOrders);
    const waUrl = `https://wa.me/${waDigits}?text=${encodeURIComponent(reminderText)}`;

    let btnTitle = `Cobrar por WhatsApp: faltante de pago entregado (${shortDisplay})`;
    if (unpaidOrders.length >= 2) {
      const grandTotal = unpaidOrders.reduce((sum, item) => sum + (Number(item.precioVenta) || 0), 0);
      btnTitle = `Cobrar por WhatsApp: resumen de ${unpaidOrders.length} pedidos entregados sin pagar (${formatCLP(grandTotal)})`;
    }

    return `
      <a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="btn-wa-reminder" title="${btnTitle}">
        <i data-lucide="message-circle" aria-hidden="true"></i>
        <span>${shortDisplay}</span>
      </a>
    `;
  }

  // 2. Caso Estado "Recepcionado" (Naranjo si pendiente de enviar, Verde si ya enviado)
  const isReceived = row && (statusSlug === "recepcionado" || (Array.isArray(row.items) && row.items.some(it => getStatusSlug(it.estado) === "recepcionado")));
  if (isReceived) {
    const receivedOrders = getCustomerReceivedOrders(row);
    const noticeText = buildReceivedOrderMessage(row, receivedOrders);
    const waUrl = `https://wa.me/${waDigits}?text=${encodeURIComponent(noticeText)}`;
    const isSent = isRowReceivedNoticeSent(row);

    const fusionAttr = row.fusionKey ? `data-fusion-key="${escapeAttr(row.fusionKey)}"` : "";
    const phoneAttr = `data-phone="${escapeAttr(phone)}"`;
    const saleIdAttr = row.saleId ? `data-sale-id="${escapeAttr(row.saleId)}"` : "";
    const codeAttr = row.code ? `data-code="${escapeAttr(row.code)}"` : "";

    if (isSent) {
      const sentTitle = `Aviso de recepción ya enviado ✓ (Click para volver a abrir WhatsApp con ${phone})`;
      return `
        <a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="phone-link phone-received-green" data-action="send-wa-received" ${saleIdAttr} ${codeAttr} ${fusionAttr} ${phoneAttr} title="${sentTitle}">
          <i data-lucide="check-check" aria-hidden="true"></i>
          <span>${shortDisplay}</span>
        </a>
      `;
    } else {
      const pendingTitle = receivedOrders.length > 1
        ? `Enviar aviso por WhatsApp: ${receivedOrders.length} pedidos recepcionados (${shortDisplay})`
        : `Enviar aviso por WhatsApp: pedido recepcionado (${shortDisplay})`;
      return `
        <a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="phone-link phone-received-orange" data-action="send-wa-received" ${saleIdAttr} ${codeAttr} ${fusionAttr} ${phoneAttr} title="${pendingTitle}">
          <i data-lucide="message-circle" aria-hidden="true"></i>
          <span>${shortDisplay}</span>
        </a>
      `;
    }
  }

  // 3. Caso Pedido al proveedor (Naranjo si el aviso está pendiente, Verde si ya se envió)
  const isOrdered = row && (statusSlug === "pedido" ||
    (Array.isArray(row.items) && row.items.some(item => getStatusSlug(item.estado) === "pedido")));
  if (isOrdered) {
    const orderedOrders = getCustomerOrderedOrders(row);
    const noticeText = buildOrderedOrderMessage(row, orderedOrders);
    const waUrl = `https://wa.me/${waDigits}?text=${encodeURIComponent(noticeText)}`;
    const isSent = isRowOrderNoticeSent(row);
    const fusionAttr = row.fusionKey ? `data-fusion-key="${escapeAttr(row.fusionKey)}"` : "";
    const phoneAttr = `data-phone="${escapeAttr(phone)}"`;
    const saleIdAttr = row.saleId ? `data-sale-id="${escapeAttr(row.saleId)}"` : "";
    const codeAttr = row.code ? `data-code="${escapeAttr(row.code)}"` : "";
    const orderCount = orderedOrders.length || 1;
    const orderLabel = orderCount > 1 ? `${orderCount} pedidos solicitados al proveedor` : "pedido solicitado al proveedor";

    return `
      <a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="phone-link phone-order-${isSent ? "green" : "orange"}" data-action="send-wa-ordered" ${saleIdAttr} ${codeAttr} ${fusionAttr} ${phoneAttr} title="${isSent ? "Aviso de pedido ya enviado" : `Enviar aviso por WhatsApp: ${orderLabel}`} (${shortDisplay})">
        <i data-lucide="${isSent ? "check-check" : "message-circle"}" aria-hidden="true"></i>
        <span>${shortDisplay}</span>
      </a>
    `;
  }

  // 4. Caso Normal (Enlace estándar de WhatsApp)
  const waUrl = `https://wa.me/${waDigits}`;
  return `
    <a href="${waUrl}" target="_blank" rel="noopener noreferrer" class="phone-link" title="Abrir WhatsApp con ${phone}">
      <i data-lucide="message-circle" aria-hidden="true"></i>
      <span>${shortDisplay}</span>
    </a>
  `;
}

// ==========================================================================
// RECONOCIMIENTO AUTOMÁTICO DE CLIENTES Y SUGERENCIAS
// ==========================================================================
let knownCustomers = new Map();
let lastAutoFilledPhone = "";
let lastAutoFilledInst = "";

function normalizeCustomerName(name) {
  if (!name) return "";
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function updateKnownCustomersDirectory(rows) {
  knownCustomers.clear();

  // rows viene ordenado de más reciente a más antiguo
  rows.forEach(row => {
    const rawName = (row.clientName || "").trim();
    if (!rawName || rawName.toLowerCase() === "cliente") return;

    const norm = normalizeCustomerName(rawName);
    if (!norm) return;

    const phone = (row.clientPhone || "").trim();
    const inst = (row.institution || "").trim();

    if (!knownCustomers.has(norm)) {
      knownCustomers.set(norm, {
        displayName: rawName,
        phone: phone,
        institution: inst,
        count: 1
      });
    } else {
      const existing = knownCustomers.get(norm);
      existing.count += 1;
      if (!existing.phone && phone) existing.phone = phone;
      if (!existing.institution && inst) existing.institution = inst;
    }
  });

  // Poblar datalist en el modal de ventas para autocompletado nativo
  const datalist = document.getElementById("customerSuggestions");
  if (datalist) {
    datalist.innerHTML = "";
    const sorted = Array.from(knownCustomers.values()).sort((a, b) =>
      a.displayName.localeCompare(b.displayName)
    );

    sorted.forEach(c => {
      const opt = document.createElement("option");
      opt.value = c.displayName;
      const details = [];
      if (c.phone) details.push(`Tel: ${c.phone}`);
      if (c.institution) details.push(`Inst: ${c.institution}`);
      if (details.length > 0) {
        opt.label = `${details.join(" | ")} (${c.count} ${c.count === 1 ? "pedido" : "pedidos"})`;
      }
      datalist.appendChild(opt);
    });
  }
}

function handleCustomerNameAutoRecognition() {
  const inputVal = manualCustomerName.value;
  const norm = normalizeCustomerName(inputVal);
  const badge = document.getElementById("customerMatchBadge");

  if (!norm || !knownCustomers.has(norm)) {
    if (badge) badge.hidden = true;
    return;
  }

  const match = knownCustomers.get(norm);

  // Autocompletar teléfono si está vacío o si mantenía el valor previo autocompletado
  if (match.phone && (!manualCustomerPhone.value.trim() || manualCustomerPhone.value.trim() === lastAutoFilledPhone)) {
    manualCustomerPhone.value = match.phone;
    lastAutoFilledPhone = match.phone;
  }

  // Autocompletar institución si está vacía o si mantenía el valor previo autocompletado
  if (match.institution && (!manualInstitution.value.trim() || manualInstitution.value.trim() === lastAutoFilledInst)) {
    manualInstitution.value = match.institution;
    lastAutoFilledInst = match.institution;
  }

  if (badge) {
    const textSpan = badge.querySelector("span");
    if (textSpan) {
      const orderWord = match.count === 1 ? "pedido previo" : "pedidos previos";
      textSpan.textContent = `Cliente reconocido (${match.count} ${orderWord})`;
    }
    badge.hidden = false;
    ensureLucideIconsReady();
  }

  // Si el cliente es el dueño (Alexander Muñoz), autoconfigurar al costo por defecto
  const isOwner = norm.includes("alexander") || (match.phone && match.phone.replace(/\D/g, "").includes("68787862"));
  if (isOwner && modalMode === "new") {
    if (btnSetAtCost && !btnSetAtCost.classList.contains("active")) {
      btnSetAtCost.classList.add("active");
      const currentCost = (manualUnitCost && manualUnitCost.value !== "") ? manualUnitCost.value : null;
      if (currentCost !== null && manualUnitPrice) {
        manualUnitPrice.value = currentCost;
      }
      updateModalFinancialPreview(false);
    }
  }
}

// 1. Cargar catálogo de Firestore para el formulario manual
async function initCatalog() {
  const data = await loadCatalogFromFirestore();
  if (data && data.products) {
    catalogProducts = data.products;
    manualProductSelect.innerHTML = `<option value="">-- Elige un perfume del catálogo --</option>`;
    catalogProducts.forEach(p => {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = `[${p.code}] ${p.name} (${p.sub || p.cat})`;
      manualProductSelect.appendChild(opt);
    });
    if (!modalNewSale.hidden && modalMode === "new" && !manualProductSelect.value && catalogProducts.length > 0) {
      manualProductSelect.selectedIndex = 1;
      populateSizeSelectForProduct(catalogProducts[0], "100 ml");
      updateModalFinancialPreview(true);
    }
  }
}

// 2. Cargar historial y desglosar cada venta individual (fila por perfume)
async function loadSales() {
  try {
    const isMobile = window.innerWidth <= 768;
    const initialColspan = isMobile ? 6 : 15;
    tableBody.innerHTML = `<tr><td colspan="${initialColspan}" style="text-align:center; padding:35px; color:var(--text-muted);"><i data-lucide="loader" class="spin"></i> Sincronizando ventas desde Firestore...</td></tr>`;
    ensureLucideIconsReady();

    const [sales, balancesCfg, expensesList] = await Promise.all([
      getSalesHistory(),
      getBalancesConfig(),
      getGastos()
    ]);

    if (balancesCfg) currentBalancesConfig = balancesCfg;
    if (expensesList) currentExpenses = expensesList;

    syncBalancesModalInputs();
    updateOctoberBalances();
    renderExpensesTable();

    const rows = [];

    sales.forEach(sale => {
      const clientName = sale.cliente?.nombre || "Cliente";
      const clientPhone = sale.cliente?.telefono || "";
      let institution = (sale.cliente?.institucion || "").trim();
      if (!institution && sale.origen) {
        const orig = sale.origen.trim();
        if (orig.toLowerCase().startsWith("venta directa (") && orig.endsWith(")")) {
          institution = orig.slice(15, -1).trim();
        } else if (!orig.toLowerCase().includes("catálogo web") && orig.toLowerCase() !== "venta directa") {
          institution = orig;
        }
      }
      if (!institution && sale.notas && sale.notas.includes("Institución:")) {
        const match = sale.notas.match(/Institución:\s*([^|;\n]+)/i);
        if (match && match[1]) institution = match[1].trim();
      }
      const estadoGeneral = sale.estado || "Entregado";
      const pagadoGeneral = sale.pagado !== false;
      const confirmadoGeneral = sale.confirmado !== false;

      const items = sale.items && sale.items.length > 0 ? sale.items : [
        {
          code: sale.codigoVenta || "S/C",
          name: "Venta registrada",
          size: "100 ml",
          qty: sale.totales?.totalUnidades || 1,
          unitPrice: sale.totales?.totalVenta || 0,
          unitCost: sale.totales?.totalCosto || 0,
          unitProfit: sale.totales?.totalGanancia || 0
        }
      ];

      items.forEach(item => {
        const qty = Number(item.qty) || 1;
        const unitPrice = Number(item.unitPrice) || 0;
        const unitCost = Number(item.unitCost) || 0;
        const unitProfit = typeof item.unitProfit === "number" ? item.unitProfit : (unitPrice - unitCost);

        const subtotalVenta = unitPrice * qty;
        const subtotalCosto = unitCost * qty;
        const subtotalGanancia = unitProfit * qty;

        rows.push({
          saleId: sale.id,
          codigoVenta: sale.codigoVenta || "",
          fecha: sale.fechaLegible || "",
          fechaISO: sale.fechaISO || "",
          createdAtDate: sale.createdAtDate || new Date(sale.fechaISO || 0),
          code: item.code || "-",
          fragrance: item.name || "Sin nombre",
          size: item.size || "100 ml",
          qty: qty,
          clientName: clientName,
          clientPhone: clientPhone,
          institution: institution,
          precioVenta: subtotalVenta,
          costo: subtotalCosto,
          ganancia: subtotalGanancia,
          estado: item.estado || estadoGeneral,
          avisoRecepcionEnviado: Boolean(item.avisoRecepcionEnviado === true || isItemReceivedNoticeSent({ saleId: sale.id, code: item.code })),
          avisoPedidoEnviado: typeof item.avisoPedidoEnviado === "boolean"
            ? item.avisoPedidoEnviado
            : isItemOrderNoticeSent({ saleId: sale.id, code: item.code }),
          pagado: (typeof item.pagado === "boolean" ? item.pagado : pagadoGeneral) || (typeof item.montoPagado === "number" && item.montoPagado >= subtotalVenta && subtotalVenta > 0),
          montoPagado: typeof item.montoPagado === "number" ? item.montoPagado : ((typeof item.pagado === "boolean" ? item.pagado : pagadoGeneral) ? subtotalVenta : 0),
          saldoPendiente: typeof item.saldoPendiente === "number" ? item.saldoPendiente : Math.max(0, subtotalVenta - (typeof item.montoPagado === "number" ? item.montoPagado : ((typeof item.pagado === "boolean" ? item.pagado : pagadoGeneral) ? subtotalVenta : 0))),
          confirmado: typeof item.confirmado === "boolean" ? item.confirmado : confirmadoGeneral,
          fechaPedidoProveedor: item.fechaPedidoProveedor || sale.fechaPedidoProveedor || null,
          idPedidoProveedor: item.idPedidoProveedor || sale.idPedidoProveedor || null,
          esCostoCero: Boolean(item.esCostoCero || unitCost === 0),
          esRegaloCliente: Boolean(item.esRegaloCliente || unitPrice === 0),
          unitCostOriginal: typeof item.unitCostOriginal === "number" ? item.unitCostOriginal : undefined,
          descuentoMartesAplicado: Boolean(item.descuentoMartesAplicado),
          costoEspecialProveedor: Boolean(item.costoEspecialProveedor)
        });
        if (item.avisoRecepcionEnviado === true) {
          setItemReceivedNoticeSent({ saleId: sale.id, code: item.code }, true);
        }
      });
    });


    // Ordenar de más reciente a más antigua
    rows.sort((a, b) => b.createdAtDate - a.createdAtDate);
    allSaleRows = rows;
    updateKnownCustomersDirectory(rows);
    applyFilters();
    renderAnalyticsDashboard(allSaleRows);
    try {
      localStorage.setItem("notes_sales_updated", Date.now().toString());
    } catch (e) {}
  } catch (err) {
    console.error("Error al cargar ventas:", err);
    const errColspan = (window.innerWidth <= 768) ? 6 : 15;
    tableBody.innerHTML = `<tr><td colspan="${errColspan}" style="text-align:center; padding:30px; color:#ef4444;">Error al consultar Firestore: ${err.message}</td></tr>`;
  }
}

// 3. Normalizar clase de estado para los colores del selector
function getStatusSlug(estado) {
  const e = (estado || "").toLowerCase().trim();
  if (e.includes("carrito")) return "encarrito";
  if (e.includes("recepcionado")) return "recepcionado";
  if (e.includes("pendiente")) return "pendiente";
  if (e.includes("entregado")) return "entregado";
  if (e.includes("cancelado")) return "cancelado";
  if (e.includes("faltante")) return "faltante";
  if (e.includes("pedido")) return "pedido";
  return "entregado";
}

function getVisibleStatusSlug(estado) {
  const statusSlug = getStatusSlug(estado);
  return statusSlug === "encarrito" ? "pendiente" : statusSlug;
}

// ==========================================================================
// FUNCIONES DE BÚSQUEDA Y TOLERANCIA A ERRORES TIPOGRÁFICOS (PORTADAS DE INDEX.HTML)
// ==========================================================================

function normalizeSearchText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function normalizeProductCode(value) {
  return normalizeSearchText(value)
    .replace(/\s+/g, "")
    .replace(/([a-z]+)0+(\d+)/g, "$1$2");
}

function getProductCodeVariants(code) {
  return String(code || "").split(/[\/,;|]/).map(normalizeProductCode).filter(Boolean);
}

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length];
}

function escapeAttr(value) {
  return String(value || "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function escapeHTML(value) {
  return String(value || "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);
}

function getAllAvailableProducts() {
  const list = [...catalogProducts];
  const seenCodes = new Set(catalogProducts.map(p => (p.code || "").toUpperCase().trim()));

  allSaleRows.forEach(r => {
    if (r.isHistoricalOrderAdjustment) return;
    const code = (r.code || "").toUpperCase().trim();
    if (code && !seenCodes.has(code)) {
      seenCodes.add(code);
      list.push({
        id: r.code,
        code: r.code,
        name: r.fragrance || r.code,
        sub: "",
        notes: "",
        price: r.precioVenta || 17000
      });
    }
  });

  return list;
}

function productMatchesQuery(p, rawQuery, allProducts = null) {
  const query = normalizeSearchText(rawQuery);
  if (!query) return true;
  const compactQuery = query.replace(/\s+/g, "");
  const codeQuery = normalizeProductCode(rawQuery);
  const queryWords = query.split(/\s+/).filter(Boolean);
  const exactCodeQuery = /^[a-z]+\d+$/.test(codeQuery);

  const prodList = allProducts || getAllAvailableProducts();
  const hasExactCodeMatch = exactCodeQuery && prodList.some(item =>
    getProductCodeVariants(item.code).includes(codeQuery)
  );
  if (hasExactCodeMatch) return getProductCodeVariants(p.code).includes(codeQuery);

  const searchableText = normalizeSearchText([p.code, p.name, p.sub, p.notes].filter(Boolean).join(" "));
  const searchableWords = searchableText.split(" ");
  return searchableText.replace(/\s+/g, "").includes(compactQuery) ||
    queryWords.every(word => searchableWords.some(searchableWord => searchableWord.startsWith(word)));
}

// Sugiere el nombre de la base de datos o catálogo más parecido a lo escrito aunque tenga errores ortográficos
function findSearchSuggestion(rawQuery, allProducts = null) {
  const query = normalizeSearchText(rawQuery);
  if (query.length < 3) return "";
  const queryWords = query.split(/\s+/).filter(Boolean);
  const prodList = allProducts || getAllAvailableProducts();

  const vocabulary = new Set();
  prodList.forEach(p => {
    normalizeSearchText([p.name, p.sub, p.code].filter(Boolean).join(" ")).split(" ")
      .forEach(word => { if (word.length >= 3 || /^\d+$/.test(word)) vocabulary.add(word); });
  });

  const corrected = queryWords.map(word => {
    if (vocabulary.has(word) || /^\d+$/.test(word)) return word;
    const maxDistance = word.length <= 4 ? 1 : 2;
    let best = word, bestDistance = maxDistance + 1;
    vocabulary.forEach(candidate => {
      const distance = editDistance(word, candidate);
      if (distance < bestDistance) { best = candidate; bestDistance = distance; }
    });
    return best;
  });
  const correctedQuery = corrected.join(" ");
  if (correctedQuery !== query) {
    const match = prodList.find(p => productMatchesQuery(p, correctedQuery, prodList));
    if (match) return match.name;
  }

  // Comparación contra el nombre completo
  const compact = query.replace(/\s+/g, "");
  let bestName = "", bestDistance = Math.max(2, Math.floor(compact.length / 4)) + 1;
  prodList.forEach(p => {
    const distance = editDistance(compact, normalizeSearchText(p.name).replace(/\s+/g, ""));
    if (distance < bestDistance) { bestName = p.name; bestDistance = distance; }
  });
  return bestName;
}

// Comprueba si una fila de venta coincide directamente con la consulta (cliente, código, institución, fragancia, etc.)
function rowMatchesDirectly(row, rawQuery, allProducts) {
  const query = normalizeSearchText(rawQuery);
  if (!query) return true;

  const compactQuery = query.replace(/\s+/g, "");
  const codeQuery = normalizeProductCode(rawQuery);

  // 1. Coincidencia directa de código normalizado (ej: "f-12" con "f12", "j00" con "j-00")
  if (codeQuery && normalizeProductCode(row.code) === codeQuery) return true;

  // 2. Coincidencia por texto completo (cliente, fragancia, código, institución, teléfono, código venta, estado)
  const fullTarget = normalizeSearchText(`${row.clientName} ${row.fragrance} ${row.code} ${row.institution} ${row.clientPhone} ${row.codigoVenta} ${row.estado}`);
  if (fullTarget.includes(query) || fullTarget.replace(/\s+/g, "").includes(compactQuery)) return true;

  // 3. Coincidencia de producto usando productMatchesQuery (código, nombre, notas, sub)
  const productStub = { code: row.code, name: row.fragrance };
  if (productMatchesQuery(productStub, rawQuery, allProducts)) return true;

  // 4. Coincidencia si cada palabra de la búsqueda aparece en algún campo del registro
  const queryWords = query.split(/\s+/).filter(Boolean);
  if (queryWords.length > 1) {
    const rowWords = fullTarget.split(/\s+/).filter(Boolean);
    const allWordsMatch = queryWords.every(qWord => {
      if (rowWords.some(rWord => rWord.startsWith(qWord) || rWord.includes(qWord))) return true;
      if (normalizeProductCode(row.code) === normalizeProductCode(qWord)) return true;
      return false;
    });
    if (allWordsMatch) return true;
  }

  return false;
}

let currentFilteredRows = [];

// 4. Filtro de búsqueda en tiempo real con tolerancia a errores tipográficos
function applyFilters() {
  const rawQuery = (searchInput.value || "").trim();
  btnClearSearch.hidden = !rawQuery;

  const unpaidRows = allSaleRows.filter(r => !r.pagado && (r.estado || "").toLowerCase().trim() === "entregado");
  const badgeUnpaidCount = document.getElementById("badgeUnpaidCount");
  if (badgeUnpaidCount) badgeUnpaidCount.textContent = unpaidRows.length;

  const baseRows = isUnpaidViewActive ? unpaidRows : allSaleRows;
  const allProds = getAllAvailableProducts();

  // Reset de avisos de sugerencia
  if (searchSuggestionBanner) {
    searchSuggestionBanner.hidden = true;
    searchSuggestionBanner.innerHTML = "";
  }
  if (tableEmptyStateSuggestion) {
    tableEmptyStateSuggestion.hidden = true;
    tableEmptyStateSuggestion.innerHTML = "";
  }

  if (!rawQuery) {
    currentFilteredRows = baseRows;
    renderTable(currentFilteredRows);
    updateMetrics(currentFilteredRows);
    updateOctoberBalances();
    return;
  }

  // 1. Filtrado directo
  const directMatches = baseRows.filter(row => rowMatchesDirectly(row, rawQuery, allProds));

  if (directMatches.length > 0) {
    currentFilteredRows = directMatches;
    renderTable(currentFilteredRows);
    updateMetrics(currentFilteredRows);
    updateOctoberBalances();
    return;
  }

  // 2. Si no hay coincidencias directas, buscar si el perfume o término está mal escrito (función de catalogo.html)
  const suggestion = findSearchSuggestion(rawQuery, allProds);

  if (suggestion) {
    // Buscar si hay filas con la fragancia sugerida corregida
    const suggestedMatches = baseRows.filter(row => rowMatchesDirectly(row, suggestion, allProds));

    if (suggestedMatches.length > 0) {
      currentFilteredRows = suggestedMatches;
      if (searchSuggestionBanner) {
        searchSuggestionBanner.innerHTML = `
          <div class="suggestion-info">
            <span class="search-suggestion-badge">¿Quisiste decir?</span>
            <span>Mostrando ventas de <strong>${escapeHTML(suggestion)}</strong></span>
            <span style="opacity: 0.75; font-size: 0.76rem;">(coincidencia aproximada para "<em>${escapeHTML(rawQuery)}</em>")</span>
          </div>
          <button type="button" class="search-suggestion-btn" data-action="apply-suggestion" data-suggestion="${escapeAttr(suggestion)}" title="Fijar búsqueda como ${escapeAttr(suggestion)}">
            Buscar "${escapeHTML(suggestion)}"
          </button>
        `;
        searchSuggestionBanner.hidden = false;
        ensureLucideIconsReady();
      }

      renderTable(currentFilteredRows);
      updateMetrics(currentFilteredRows);
      updateOctoberBalances();
      return;
    } else {
      // La sugerencia existe en el catálogo pero no hay ventas de ese producto
      currentFilteredRows = [];
      renderTable([]);
      if (tableEmptyStateDesc) {
        tableEmptyStateDesc.textContent = `No se encontraron ventas para "${rawQuery}".`;
      }
      if (tableEmptyStateSuggestion) {
        tableEmptyStateSuggestion.innerHTML = `¿Quisiste decir <button type="button" class="search-suggestion-btn" data-action="apply-suggestion" data-suggestion="${escapeAttr(suggestion)}">${escapeAttr(suggestion)}</button>?`;
        tableEmptyStateSuggestion.hidden = false;
      }
      return;
    }
  }

  // 3. Sin coincidencias ni sugerencias
  currentFilteredRows = [];
  renderTable([]);
  if (tableEmptyStateDesc) {
    tableEmptyStateDesc.textContent = `No se encontraron ventas coincidentes con "${rawQuery}".`;
  }
}

// ==========================================================================
// REGISTRO DE FILAS FUSIONADAS POR CLIENTE (PEDIDOS MULTI-PRODUCTO)
// ==========================================================================
const activeFusedRowsMap = new Map();

function normalizeCustomerPhone(phone) {
  if (!phone) return "";
  const digits = String(phone).replace(/\D/g, "");
  return digits.length >= 8 ? digits.slice(-9) : digits;
}

function normalizeCustomerString(str) {
  if (!str) return "";
  return String(str).trim().toLowerCase();
}

function formatCustomerProductsSummary(products) {
  if (!Array.isArray(products) || products.length === 0) return "";
  if (products.length === 1) {
    return products[0].fragrance;
  }
  const map = new Map();
  products.forEach(p => {
    const key = `${p.fragrance} (${p.size})`;
    map.set(key, (map.get(key) || 0) + (Number(p.qty) || 1));
  });
  return Array.from(map.entries())
    .map(([desc, q]) => q > 1 ? `${desc} [x${q}]` : desc)
    .join(" + ");
}

function fuseRowsByCustomer(rowsList, batchKey = "") {
  if (!Array.isArray(rowsList) || rowsList.length === 0) return [];

  const groupsMap = new Map();
  const order = [];

  rowsList.forEach((row, originalIdx) => {
    const normName = normalizeCustomerString(row.clientName);
    const normPhone = normalizeCustomerPhone(row.clientPhone);
    const normInst = normalizeCustomerString(row.institution);

    const canFuse = !row.isReadOnly && normName && normName !== "-" && normName !== "cliente" && normName !== "sin cliente";
    const fusionKey = canFuse ? `${batchKey}__${normName}__${normPhone}__${normInst}` : `solo_${originalIdx}_${row.saleId}_${row.code}`;

    if (!groupsMap.has(fusionKey)) {
      groupsMap.set(fusionKey, []);
      order.push(fusionKey);
    }
    groupsMap.get(fusionKey).push(row);
  });

  const result = [];
  const isPendingGroup = batchKey === "PENDIENTE";

  const mapItemForBatch = (it) => {
    if (!isPendingGroup) {
      return {
        saleId: it.saleId,
        code: it.code,
        fragrance: it.fragrance,
        size: it.size,
        qty: it.qty,
        precioVenta: it.precioVenta,
        costo: it.costo,
        ganancia: it.ganancia,
        estado: it.estado,
        avisoRecepcionEnviado: it.avisoRecepcionEnviado,
        pagado: it.pagado,
        montoPagado: it.montoPagado,
        saldoPendiente: it.saldoPendiente,
        descuentoMartesAplicado: it.descuentoMartesAplicado,
        costoEspecialProveedor: it.costoEspecialProveedor
      };
    }
    const eff = getEffectivePendingFinancials(it);
    return {
      saleId: it.saleId,
      code: it.code,
      fragrance: it.fragrance,
      size: it.size,
      qty: it.qty,
      precioVenta: it.precioVenta,
      costo: eff.effectiveCosto,
      costoBase: eff.baseCosto,
      baseUnitCost: eff.baseUnitCost,
      unitCostEffective: eff.effectiveUnitCost,
      costSource: eff.costSource,
      discountPct: eff.discountPct,
      ganancia: eff.effectiveGanancia,
      estado: it.estado,
      avisoRecepcionEnviado: it.avisoRecepcionEnviado,
      pagado: it.pagado,
      montoPagado: it.montoPagado,
      saldoPendiente: it.saldoPendiente
    };
  };

  order.forEach(fusionKey => {
    const items = groupsMap.get(fusionKey);
    const mappedProducts = items.map(mapItemForBatch);

    if (items.length === 1) {
      const r = items[0];
      const mp = mappedProducts[0];
      const isSolo = fusionKey.startsWith("solo_");
      const fKey = isSolo ? `${r.saleId}__${r.code}` : fusionKey;
      const fusedObj = {
        ...r,
        costo: mp.costo,
        ganancia: mp.ganancia,
        costSource: mp.costSource,
        baseUnitCost: mp.baseUnitCost,
        unitCostEffective: mp.unitCostEffective,
        discountPct: mp.discountPct,
        isFused: false,
        fusionKey: fKey,
        items: [r],
        products: mappedProducts
      };
      result.push(fusedObj);
      activeFusedRowsMap.set(fKey, fusedObj);
      activeFusedRowsMap.set(`${r.saleId}__${r.code}`, fusedObj);
    } else {
      const primary = items[0];
      const totalQty = mappedProducts.reduce((sum, it) => sum + (Number(it.qty) || 1), 0);
      const totalVenta = mappedProducts.reduce((sum, it) => sum + (Number(it.precioVenta) || 0), 0);
      const totalCosto = mappedProducts.reduce((sum, it) => sum + (Number(it.costo) || 0), 0);
      const totalGanancia = mappedProducts.reduce((sum, it) => sum + (Number(it.ganancia) || 0), 0);
      const totalMontoPagado = items.reduce((sum, it) => sum + (Number(it.montoPagado) || 0), 0);
      const totalSaldoPendiente = Math.max(0, totalVenta - totalMontoPagado);
      const isAllPaid = (totalMontoPagado >= totalVenta && totalVenta > 0) || items.every(it => it.pagado);

      const fusedObj = {
        ...primary,
        isFused: true,
        fusionKey: fusionKey,
        items: items,
        products: mappedProducts,
        qty: totalQty,
        precioVenta: totalVenta,
        costo: totalCosto,
        ganancia: totalGanancia,
        montoPagado: totalMontoPagado,
        saldoPendiente: totalSaldoPendiente,
        pagado: isAllPaid,
        estado: primary.estado,
        avisoRecepcionEnviado: items.every(it => it.avisoRecepcionEnviado)
      };

      result.push(fusedObj);
      activeFusedRowsMap.set(fusionKey, fusedObj);
      items.forEach(it => {
        activeFusedRowsMap.set(`${it.saleId}__${it.code}`, fusedObj);
      });
    }
  });

  return result;
}

function renderPendingProductCostHtml(p, fallbackSaleId) {
  const sId = p.saleId || fallbackSaleId || "";
  const qty = Math.max(1, Number(p.qty) || 1);
  const unitCost = typeof p.unitCostEffective === "number"
    ? p.unitCostEffective
    : Math.round((Number(p.costo) || 0) / qty);
  const baseTotal = (p.baseUnitCost || 0) * qty;

  let valueHtml = p.costo === 0
    ? '<span class="badge-zero-cost" title="Sin costo para nosotros (Canje de puntos o regalo del proveedor)">$0 (Canje)</span>'
    : `<span>${formatCLP(p.costo)}</span>`;

  let badgeHtml = "";
  if (p.costSource === "tuesday") {
    badgeHtml = `<span class="badge-tuesday-discount" title="Costo normal: ${formatCLP(baseTotal)} (-${p.discountPct || 10}% Martes)">-${p.discountPct || 10}%</span>`;
  } else if (p.costSource === "custom") {
    badgeHtml = `<span class="badge-custom-cost" title="Costo normal: ${formatCLP(baseTotal)} (Editado para este pedido)">Editado</span>`;
  }

  return `
    <div class="pending-cost-cell-wrap" data-sale-id="${escapeAttr(sId)}" data-code="${escapeAttr(p.code)}" data-size="${escapeAttr(p.size)}">
      <button type="button" class="pending-cost-edit-btn" data-action="edit-pending-cost" data-sale-id="${escapeAttr(sId)}" data-code="${escapeAttr(p.code)}" data-size="${escapeAttr(p.size)}" data-current-unit-cost="${unitCost}" title="Clic para modificar costo unitario en Pendientes">
        ${valueHtml}
        ${badgeHtml}
        <i data-lucide="pencil" style="width: 11px; height: 11px; opacity: 0.5;"></i>
      </button>
      ${p.costSource === "custom" ? `<button type="button" class="btn-inline-cost-action" data-action="reset-pending-cost" data-sale-id="${escapeAttr(sId)}" data-code="${escapeAttr(p.code)}" data-size="${escapeAttr(p.size)}" title="Restablecer costo automático">↺</button>` : ''}
    </div>
  `;
}

// Helper para renderizar una fila individual
function renderTableRow(row, rowNum, isPending) {
  const statusSlug = getVisibleStatusSlug(row.estado);
  const hasAbono = !row.pagado && (row.montoPagado > 0) && (row.montoPagado < row.precioVenta);
  const products = row.products && row.products.length > 0 ? row.products : [{
    saleId: row.saleId,
    code: row.code,
    fragrance: row.fragrance,
    size: row.size,
    qty: row.qty,
    precioVenta: row.precioVenta,
    costo: row.costo,
    ganancia: row.ganancia,
    costSource: row.costSource,
    baseUnitCost: row.baseUnitCost,
    unitCostEffective: row.unitCostEffective,
    discountPct: row.discountPct
  }];

  const isMulti = products.length > 1;

  // Renderizado para móviles: listado de perfumes ordenado y total
  const mobilePerfumeSummary = isMulti
    ? formatCustomerProductsSummary(products)
    : row.fragrance;
  const mobilePerfumeDetails = isMulti
    ? `${formatCLP(row.precioVenta)} • ${row.qty} un.`
    : `(${row.size}) • ${row.precioVenta === 0 ? 'Regalo' : formatCLP(row.precioVenta)}`;

  // En Desktop: stack si hay múltiples productos
  const desktopCodeHtml = isMulti
    ? `<div style="display: flex; flex-direction: column; gap: 3px;">
         ${products.map(p => `<span class="code-chip">${p.code}</span>`).join("")}
       </div>`
    : `<span class="code-chip">${row.code}</span>`;

  const desktopFragranceHtml = isMulti
    ? `<div style="display: flex; flex-direction: column; gap: 4px;">
         ${products.map(p => `
           <div class="fragrance-name" title="${escapeAttr(p.fragrance)}">
             ${p.costo === 0 && p.precioVenta > 0 ? '<span class="badge-zero-cost" style="font-size: 0.65rem; padding: 0 4px; margin-right: 4px; line-height: 1.4;">PUNTOS</span>' : ''}
             ${p.precioVenta === 0 ? '<span class="badge-client-gift" style="font-size: 0.65rem; padding: 0 4px; margin-right: 4px; line-height: 1.4;">REGALO</span>' : ''}
             ${escapeAttr(p.fragrance)}
           </div>
         `).join("")}
       </div>`
    : `<div class="fragrance-name" title="${escapeAttr(row.fragrance)}">
         ${row.costo === 0 && row.precioVenta > 0 ? '<span class="badge-zero-cost" style="font-size: 0.65rem; padding: 0 4px; margin-right: 4px; line-height: 1.4;">PUNTOS</span>' : ''}
         ${row.precioVenta === 0 ? '<span class="badge-client-gift" style="font-size: 0.65rem; padding: 0 4px; margin-right: 4px; line-height: 1.4;">REGALO</span>' : ''}
         ${escapeAttr(row.fragrance)}
       </div>`;

  const desktopSizeHtml = isMulti
    ? `<div style="display: flex; flex-direction: column; gap: 3px;">
         ${products.map(p => `<span class="size-tag">${escapeAttr(p.size)}</span>`).join("")}
       </div>`
    : `<span class="size-tag">${escapeAttr(row.size)}</span>`;

  const desktopCostHtml = isPending
    ? (isMulti
        ? `<div style="display: flex; flex-direction: column; gap: 3px; align-items: flex-end;">
             ${products.map(p => renderPendingProductCostHtml(p, row.saleId)).join("")}
           </div>`
        : renderPendingProductCostHtml(products[0], row.saleId))
    : (row.costo === 0
        ? '<span class="badge-zero-cost" title="Sin costo para nosotros (Canje de puntos o regalo del proveedor)">$0 (Canje)</span>'
        : `${formatCLP(row.costo)}${row.descuentoMartesAplicado ? ' <span class="badge-tuesday-discount" title="Descuento Martes aplicado">-10%</span>' : (row.costoEspecialProveedor ? ' <span class="badge-custom-cost" title="Costo especial proveedor">Desc.</span>' : '')}`);

  const fusionAttr = row.fusionKey ? `data-fusion-key="${escapeAttr(row.fusionKey)}"` : '';
  const isReadOnlyRow = Boolean(row.isReadOnly);
  const canRemoveHistoricalAdjustment = Boolean(row.canRemoveFromSalesSheet);

  return `
    <tr data-sale-id="${row.saleId}" data-code="${row.code}" ${fusionAttr}>
      <td class="td-num">
        ${canRemoveHistoricalAdjustment
          ? `<span class="td-row-number">${rowNum}</span>`
          : `<button type="button" class="btn-move-sale-row" data-action="select-batch-move" data-sale-id="${escapeAttr(row.saleId)}" data-code="${escapeAttr(row.code)}" ${fusionAttr} draggable="${!isUnpaidViewActive && !isReadOnlyRow}" ${isUnpaidViewActive || isReadOnlyRow ? "disabled" : ""} aria-label="Mover pedido ${rowNum}" title="${isReadOnlyRow ? "Sincronizado desde Pedidos (al costo)" : (isUnpaidViewActive ? "Disponible en la tabla de ventas" : "Haz clic y luego elige el pedido proveedor, o arrastra hasta él")}">
             ${rowNum}
           </button>`}
      </td>
      <td class="td-date">${row.fecha || "-"}</td>
      <td class="td-code">
        ${desktopCodeHtml}
      </td>
      <td class="td-name">
        ${desktopFragranceHtml}
      </td>
      <td class="td-size">
        ${desktopSizeHtml}
      </td>
      <td class="qty-val">${row.qty}</td>
      <td class="td-client">
        <span class="client-name" title="${escapeAttr(row.clientName)}">${escapeAttr(row.clientName)}</span>
      </td>
      <td class="td-phone">
        ${renderPhoneCell(row.clientPhone, row)}
      </td>
      <td class="td-inst">
        <span class="inst-name" title="${escapeAttr(row.institution || "-")}">${escapeAttr(row.institution || "-")}</span>
      </td>
      <td class="price-cell">
        ${row.precioVenta === 0 ? '<span class="badge-client-gift">$0 (Regalo)</span>' : formatCLP(row.precioVenta)}
      </td>
      <td class="cost-cell">
        ${desktopCostHtml}
      </td>
      <td class="profit-cell ${row.ganancia === 0 ? 'profit-zero' : ''}">${row.ganancia > 0 ? '+' : ''}${formatCLP(row.ganancia)}</td>
      <td class="td-status">
        ${canRemoveHistoricalAdjustment
          ? `<span class="item-status-badge status-facturado">Entregado</span>`
          : `<div class="status-select-wrap">
               <span class="status-dot dot-${statusSlug}"></span>
               <select class="status-dropdown opt-${statusSlug}" data-action="change-status" data-sale-id="${row.saleId}" data-code="${row.code}" ${fusionAttr} ${isReadOnlyRow ? "disabled" : ""}>
                 <option value="Pedido" ${statusSlug === "pedido" ? "selected" : ""}>Pedido</option>
                 <option value="Recepcionado" ${statusSlug === "recepcionado" ? "selected" : ""}>Recepcionado</option>
                 <option value="Pendiente" ${statusSlug === "pendiente" ? "selected" : ""}>Pendiente</option>
                 <option value="Entregado" ${statusSlug === "entregado" ? "selected" : ""}>Entregado</option>
                 <option value="Cancelado" ${statusSlug === "cancelado" ? "selected" : ""}>Cancelado</option>
                 <option value="Faltante" ${statusSlug === "faltante" ? "selected" : ""}>Faltante</option>
               </select>
             </div>`}
      </td>
      <td class="cell-check td-paid">
        ${canRemoveHistoricalAdjustment
          ? `<span class="btn-pay-status status-paid" title="Venta al costo registrada"><i data-lucide="check"></i></span>`
          : `<button type="button" class="btn-pay-status ${row.pagado ? 'status-paid' : (hasAbono ? 'status-partial' : 'status-unpaid')}" data-action="open-payment-modal" data-sale-id="${row.saleId}" data-code="${row.code}" ${fusionAttr} ${isReadOnlyRow ? "disabled" : ""} title="${isReadOnlyRow ? 'Sincronizado desde Pedidos (al costo)' : (row.pagado ? 'Pagado al 100% (Click para editar o gestionar cuotas)' : (hasAbono ? 'Abono: ' + formatCLP(row.montoPagado) + ' (Resta: ' + formatCLP(row.saldoPendiente) + ')' : 'Pendiente de pago (Click para pagar o abonar)'))}">
             <i data-lucide="${row.pagado ? 'check' : (hasAbono ? 'clock' : 'circle')}"></i>
           </button>`}
      </td>
      ${!isUnpaidViewActive ? `
        <td class="td-action" style="text-align: center; white-space: nowrap;">
          ${canRemoveHistoricalAdjustment
            ? `<button type="button" class="btn-edit-row btn-remove-historical-adjustment" data-action="remove-historical-adjustment" data-sale-id="${escapeAttr(row.saleId)}" title="Quitar de la planilla de Ventas">
                 <i data-lucide="trash-2" aria-hidden="true"></i>
               </button>`
            : isReadOnlyRow
              ? `<span class="badge-supplier-tag tag-locked" title="Ítem al costo sincronizado desde Pedidos (${escapeAttr(row.codigoVenta || 'Pedido')})"><i data-lucide="lock" aria-hidden="true"></i></span>`
            : `<button class="btn-edit-row" data-action="edit-row" data-sale-id="${row.saleId}" data-code="${row.code}" ${fusionAttr} title="Editar venta o eliminar">
                <i data-lucide="pencil" aria-hidden="true"></i>
              </button>`}
        </td>
      ` : ''}
    </tr>
  `;
}

// 5. Renderizar filas en la tabla con controles interactivos y agrupación por lotes proveedor
function renderTable(rows) {
  clearMoveSelection();
  if (rows.length === 0) {
    tableBody.innerHTML = "";
    emptyState.hidden = false;
    return;
  }

  emptyState.hidden = true;
  activeFusedRowsMap.clear();

  document.body.classList.toggle("view-unpaid-active", isUnpaidViewActive);
  const thAction = document.querySelector(".spreadsheet-table thead .th-action");
  if (thAction) {
    thAction.hidden = isUnpaidViewActive;
    thAction.style.display = isUnpaidViewActive ? "none" : "";
  }

  const isMobileScreen = window.innerWidth <= 768;
  const headerColspan = isMobileScreen ? (isUnpaidViewActive ? 5 : 6) : (isUnpaidViewActive ? 14 : 15);

  // Si estamos en la vista de Faltantes por Pagar
  if (isUnpaidViewActive) {
    const totalUnpaidAmount = rows.reduce((sum, r) => sum + (typeof r.saldoPendiente === "number" ? r.saldoPendiente : r.precioVenta), 0);
    const fusedUnpaid = fuseRowsByCustomer(rows, "FALTANTES");

    let html = `
      <tr class="tr-supplier-header" style="background: rgba(239, 68, 68, 0.12); border-left: 4px solid #ef4444;">
        <td colspan="${headerColspan}">
          <div style="display: flex; justify-content: space-between; align-items: center; padding: 6px 12px; flex-wrap: wrap; gap: 8px;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span class="supplier-status-icon" style="background: rgba(239, 68, 68, 0.2); color: #ef4444; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; border-radius: 50%;" title="Faltantes por pagar (${rows.length} perfumes)">
                <i data-lucide="receipt" style="width: 15px; height: 15px;"></i>
              </span>
            </div>
            <div>
              <span class="badge-supplier-tag" style="background: rgba(239, 68, 68, 0.2); color: #dc2626; font-weight: 700;">
                Total a Cobrar: ${formatCLP(totalUnpaidAmount)}
              </span>
            </div>
          </div>
        </td>
      </tr>
    `;
    let idx = fusedUnpaid.length;
    fusedUnpaid.forEach(r => {
      html += renderTableRow(r, idx--, false);
    });
    tableBody.innerHTML = html;
    ensureLucideIconsReady();
    return;
  }

  // Agrupación de filas: Pendientes vs Lotes de Pedidos Proveedor
  const pendingRows = [];
  const orderedBatches = {};

  rows.forEach(r => {
    const batchInfo = resolveSupplierBatch(r);
    if (batchInfo.isPending) {
      pendingRows.push(r);
    } else {
      const bKey = batchInfo.batchKey;
      if (!orderedBatches[bKey]) {
        orderedBatches[bKey] = {
          batchKey: bKey,
          title: batchInfo.title,
          rows: []
        };
      }
      orderedBatches[bKey].rows.push(r);
    }
  });

  // 2. Grupos de Lotes de Pedidos Proveedor (Ordenados por fecha descendente)
  const sortedBatchKeys = Object.keys(orderedBatches).sort((a, b) => b.localeCompare(a));

  // Fusionar por cliente dentro de cada lote o sección
  const fusedPendingRows = pendingRows.length > 0 ? fuseRowsByCustomer(pendingRows, "PENDIENTE") : [];
  const fusedBatchMap = {};
  let totalFusedCount = fusedPendingRows.length;

  sortedBatchKeys.forEach(bKey => {
    fusedBatchMap[bKey] = fuseRowsByCustomer(orderedBatches[bKey].rows, bKey);
    totalFusedCount += fusedBatchMap[bKey].length;
  });

  let html = "";
  let overallIndex = totalFusedCount;

  // 1. Sección PENDIENTES POR PEDIR AL PROVEEDOR
  if (pendingRows.length > 0) {
    const isPendingTueActive = isPendingTuesdayDiscountActive();
    const pendingDiscountPct = Number(currentBalancesConfig?.descuentoMartesPorcentaje) || 10;
    const supplierPendingRows = pendingRows.filter(r => getStatusSlug(r.estado) !== "cancelado");
    const cancelledRows = pendingRows.filter(r => getStatusSlug(r.estado) === "cancelado");
    const pendingUnits = supplierPendingRows.reduce((sum, r) => sum + r.qty, 0);
    const cancelledUnits = cancelledRows.reduce((sum, r) => sum + r.qty, 0);
    const pendingBaseCost = supplierPendingRows.reduce((sum, r) => sum + r.costo, 0);
    const pendingCost = supplierPendingRows.reduce((sum, r) => sum + getEffectivePendingFinancials(r).effectiveCosto, 0);
    const pendingSale = supplierPendingRows.reduce((sum, r) => sum + r.precioVenta, 0);
    const pendingSavings = Math.max(0, pendingBaseCost - pendingCost);

    const minShipping = getNumericConfigValue(currentBalancesConfig?.envioGratisMinimo, 120000);
    const shippingFeeAmt = getNumericConfigValue(currentBalancesConfig?.costoEnvioFijo, 6000);
    const hasFreeShipping = pendingBaseCost >= minShipping;
    const pendingShippingFee = (pendingBaseCost > 0 && !hasFreeShipping) ? shippingFeeAmt : 0;
    const pendingTotalCost = pendingCost + pendingShippingFee;
    const pendingProfit = pendingSale - pendingTotalCost;

    const diffShipping = Math.max(0, minShipping - pendingBaseCost);
    const progressShipping = minShipping > 0 ? Math.min(100, Math.round((pendingBaseCost / minShipping) * 100)) : 100;
    const isPendingCollapsed = collapsedSupplierBatches.has("PENDIENTE");
    const shippingTag = diffShipping > 0
      ? `<span class="badge-supplier-tag tag-shipping-pending" title="Meta para envío gratis: ${formatCLP(minShipping)} (Falta: ${formatCLP(diffShipping)} - ${progressShipping}%. Flete: ${formatCLP(shippingFeeAmt)})" data-action="show-shipping-info" data-shipping-info="🚚 Falta ${formatCLP(diffShipping)} para envío gratis (Meta: ${formatCLP(minShipping)}). Flete: ${formatCLP(shippingFeeAmt)}" style="cursor: pointer;">
           <i data-lucide="truck" style="width: 13px; height: 13px;"></i>
         </span>`
      : `<span class="badge-supplier-tag tag-shipping-reached" title="¡Meta de envío gratis superada! (${formatCLP(pendingBaseCost)} / ${formatCLP(minShipping)})" data-action="show-shipping-info" data-shipping-info="🎉 ¡Envío gratis alcanzado! (${formatCLP(pendingBaseCost)} / ${formatCLP(minShipping)})" style="cursor: pointer;">
           <i data-lucide="check-circle" style="width: 13px; height: 13px;"></i>
         </span>`;

    html += `
      <tr class="tr-batches-section-divider section-pending">
        <td colspan="${headerColspan}">
          <div class="batches-section-divider-content">
            <span class="batches-divider-line line-pending"></span>
            <div class="batches-divider-badge badge-pending">
              <i data-lucide="clock"></i>
              <span>Por Pedir al Proveedor</span>
              <span class="batches-count-pill pill-pending">${pendingUnits} un.</span>
              ${cancelledUnits > 0 ? `<span class="batches-count-pill pill-cancelled">${cancelledUnits} cancelados</span>` : ''}
            </div>
            <span class="batches-divider-line line-pending"></span>
          </div>
        </td>
      </tr>
      <tr class="tr-supplier-header group-pending" data-batch-key="PENDIENTE">
        <td colspan="${headerColspan}">
          <div class="supplier-header-content">
            <div class="supplier-header-top">
              <div class="supplier-header-title">
                <span class="supplier-status-icon pending-icon">
                  <i data-lucide="clock"></i>
                </span>
                <strong style="color: #b45309; font-size: 0.90rem;">PENDIENTES</strong>
                <span class="badge-supplier-tag badge-units" style="background: rgba(245, 158, 11, 0.2); color: #b45309;">
                  ${pendingUnits} un.
                </span>
                ${cancelledUnits > 0 ? `<span class="badge-supplier-tag badge-cancelled-units">${cancelledUnits} cancelados</span>` : ''}
              </div>
              <div class="supplier-header-actions">
                <label class="pending-tuesday-toggle-pill ${isPendingTueActive ? 'is-active' : ''}" title="Activar/desactivar descuento de Martes (-${pendingDiscountPct}% proveedor) en Pendientes sin modificar la base de datos">
                  <input type="checkbox" id="togglePendingTuesdayDiscount" ${isPendingTueActive ? 'checked' : ''}>
                  <i data-lucide="tag" style="width: 12px; height: 12px;"></i>
                  <span>Martes -${pendingDiscountPct}%</span>
                </label>
                ${shippingTag}
                <button type="button" class="btn-create-supplier-batch" id="btnOpenBatchModal" title="Abrir resumen y preparar pedido al proveedor">
                  <i data-lucide="package-plus"></i>
                  <span>Pasar a Pedido</span>
                </button>
                <button type="button" class="btn-toggle-batch" data-action="toggle-batch-collapse" data-batch-key="PENDIENTE" title="Contraer o desplegar perfumes pendientes">
                  <i data-lucide="${isPendingCollapsed ? 'chevron-right' : 'chevron-down'}"></i>
                  <span>${isPendingCollapsed ? 'Desplegar' : 'Contraer'}</span>
                </button>
              </div>
            </div>

            <!-- Resumen Financiero: Tarjeta limpia de 3 columnas -->
            <div class="batch-summary-grid">
              <div class="batch-mobile-stat">
                <span class="stat-label">Venta</span>
                <span class="stat-value">${formatCLP(pendingSale)}</span>
              </div>
              <div class="batch-mobile-stat" title="Costo estimado a pagar al proveedor${pendingSavings > 0 ? ` (Normal: ${formatCLP(pendingBaseCost)}, Ahorro: -${formatCLP(pendingSavings)})` : ''}${pendingShippingFee > 0 ? `. Flete: +${formatCLP(pendingShippingFee)}` : (hasFreeShipping ? '. Envío Gratis.' : '')}">
                <span class="stat-label">Costo Est.</span>
                <span class="stat-value val-cost">${formatCLP(pendingTotalCost)}</span>
                ${pendingSavings > 0 ? `<span style="font-size: 0.66rem; color: #9333ea; font-weight: 700;">-${formatCLP(pendingSavings)} desc.</span>` : ''}
              </div>
              <div class="batch-mobile-stat stat-highlight" title="Ganancia Real Estimada (Venta - Costo Est. ${pendingShippingFee > 0 ? 'incluyendo flete' : ''})">
                <span class="stat-label">Ganancia</span>
                <span class="stat-value val-profit">${pendingProfit > 0 ? '+' : ''}${formatCLP(pendingProfit)}</span>
              </div>
            </div>
          </div>
        </td>
      </tr>
    `;

    fusedPendingRows.forEach(r => {
      let rHtml = renderTableRow(r, overallIndex--, true);
      if (isPendingCollapsed) {
        rHtml = rHtml.replace('<tr ', '<tr data-batch-row="PENDIENTE" class="batch-collapsed-row row-pending-item" ');
      } else {
        rHtml = rHtml.replace('<tr ', '<tr data-batch-row="PENDIENTE" class="row-pending-item" ');
      }
      html += rHtml;
    });
  }

  // Separador de sección entre Pendientes y Pedidos Realizados
  if (sortedBatchKeys.length > 0) {
    html += `
      <tr class="tr-batches-section-divider">
        <td colspan="${headerColspan}">
          <div class="batches-section-divider-content">
            <span class="batches-divider-line"></span>
            <div class="batches-divider-badge">
              <i data-lucide="package-check" style="width: 15px; height: 15px;"></i>
              <span>Pedidos al Proveedor</span>
              <span class="batches-count-pill">${sortedBatchKeys.length} lotes</span>
            </div>
            <span class="batches-divider-line"></span>
          </div>
        </td>
      </tr>
    `;
  }

  sortedBatchKeys.forEach(batchKey => {
    const batchObj = orderedBatches[batchKey];
    const bRows = batchObj.rows;
    const bFusedRows = fusedBatchMap[batchKey] || [];
    const supplierRows = bRows.filter(r => getStatusSlug(r.estado) !== "cancelado");
    const cancelledRows = bRows.filter(r => getStatusSlug(r.estado) === "cancelado");
    const bUnits = supplierRows.reduce((sum, r) => sum + r.qty, 0);
    const bCancelledUnits = cancelledRows.reduce((sum, r) => sum + r.qty, 0);
    const bCost = supplierRows.reduce((sum, r) => sum + r.costo, 0);
    const bSale = supplierRows.reduce((sum, r) => sum + r.precioVenta, 0);
    const bTitle = batchObj.title || getSupplierBatchTitle(batchKey);
    const isCollapsed = collapsedSupplierBatches.has(batchKey);

    // Cálculos de descuento y costo exacto del lote
    const hasPerItemCostData = supplierRows.some(r => r.unitCostOriginal !== undefined || r.descuentoMartesAplicado || r.costoEspecialProveedor);
    const isTuesdayDiscountActive = tuesdayBatches.has(batchKey);
    const discountPct = Number(currentBalancesConfig?.descuentoMartesPorcentaje) || 10;
    const discountAmt = (!hasPerItemCostData && isTuesdayDiscountActive) ? Math.round(bCost * (discountPct / 100)) : 0;
    const costAfterDiscount = bCost - discountAmt;
    const bOriginalCost = hasPerItemCostData
      ? supplierRows.reduce((s, r) => s + (r.unitCostOriginal !== undefined ? r.unitCostOriginal * r.qty : r.costo), 0)
      : bCost;
    const bSavedAmt = hasPerItemCostData ? Math.max(0, bOriginalCost - bCost) : discountAmt;

    const minShipping = getNumericConfigValue(currentBalancesConfig?.envioGratisMinimo, 120000);
    const shippingFeeAmt = getNumericConfigValue(currentBalancesConfig?.costoEnvioFijo, 6000);
    const hasFreeShipping = costAfterDiscount >= minShipping;
    const shippingFee = (costAfterDiscount > 0 && !hasFreeShipping) ? shippingFeeAmt : 0;

    const totalCostoFinal = costAfterDiscount;
    const bProfit = bSale - totalCostoFinal;
    const supplierTotalTitle = `Total proveedor sin envío (${hasFreeShipping ? 'Envío gratis. ' : ''}Costo base: ${formatCLP(totalCostoFinal)})`;

    html += `
      <tr class="tr-supplier-header group-ordered" data-batch-key="${batchKey}">
        <td colspan="${headerColspan}">
          <div class="supplier-header-content">
            <div class="supplier-header-top">
              <div class="supplier-header-title">
                <span class="supplier-status-icon ordered-icon" title="${escapeAttr(bTitle)}">
                  <i data-lucide="package-check"></i>
                </span>
                <span class="badge-supplier-tag badge-units">
                  ${bUnits} un.
                </span>
                ${bCancelledUnits > 0 ? `<span class="badge-supplier-tag badge-cancelled-units">${bCancelledUnits} cancelados</span>` : ''}
              </div>
              <div class="supplier-header-actions">
                ${shippingFee > 0 ? `
                  <span class="badge-supplier-tag tag-shipping-separate" title="Costo de envío separado; no incluido en Total Prov ni en la ganancia">
                    +${formatCLP(shippingFee)}
                  </span>
                ` : ''}
                <a href="pedidos.html?batch=${batchKey}" class="badge-supplier-tag" style="text-decoration: none; color: var(--gold-primary); display: inline-flex; align-items: center; gap: 3px;" title="Ver en Historial de Pedidos">
                  <i data-lucide="external-link"></i>
                </a>
                <span class="badge-supplier-tag tag-locked" title="Pedido Cerrado">
                  <i data-lucide="lock"></i>
                </span>
                <button type="button" class="btn-toggle-batch" data-action="toggle-batch-collapse" data-batch-key="${batchKey}">
                  <i data-lucide="${isCollapsed ? 'chevron-right' : 'chevron-down'}"></i>
                  <span>${isCollapsed ? 'Desplegar' : 'Contraer'}</span>
                </button>
              </div>
            </div>

            <!-- Resumen Financiero: Tarjeta limpia de 3 columnas -->
            <div class="batch-summary-grid">
              <div class="batch-mobile-stat">
                <span class="stat-label">Venta</span>
                <span class="stat-value">${formatCLP(bSale)}</span>
              </div>
              <div class="batch-mobile-stat" title="${supplierTotalTitle}${bSavedAmt > 0 ? ` Ahorro aplicado: -${formatCLP(bSavedAmt)}. Costo base: ${formatCLP(bOriginalCost)}` : ''}">
                <span class="stat-label">Total Prov</span>
                <span class="stat-value val-cost">${formatCLP(totalCostoFinal)}</span>
              </div>
              <div class="batch-mobile-stat stat-highlight" title="Ganancia Real (Venta - Total Proveedor)">
                <span class="stat-label">Ganancia</span>
                <span class="stat-value val-profit">${bProfit > 0 ? '+' : ''}${formatCLP(bProfit)}</span>
              </div>
            </div>
          </div>
        </td>
      </tr>
    `;

    bFusedRows.forEach(r => {
      let rHtml = renderTableRow(r, overallIndex--, false);
      if (isCollapsed) {
        rHtml = rHtml.replace('<tr ', `<tr data-batch-row="${batchKey}" class="batch-collapsed-row" `);
      } else {
        rHtml = rHtml.replace('<tr ', `<tr data-batch-row="${batchKey}" `);
      }
      html += rHtml;
    });
  });

  tableBody.innerHTML = html;
  ensureLucideIconsReady();
}

let selectedRowsForMove = null;
let lastMoveDragAt = 0;
let isSavingMove = false;

function clearMoveSelection() {
  selectedRowsForMove = null;
  tableBody.querySelectorAll(".move-selected-row, .move-drop-hover").forEach(element => {
    element.classList.remove("move-selected-row", "move-drop-hover");
  });
  tableBody.querySelectorAll(".move-drop-target").forEach(element => {
    element.classList.remove("move-drop-target");
  });
}

function selectRowsForMove(button) {
  const fusionKey = button.dataset.fusionKey;
  const fusedGroup = fusionKey ? activeFusedRowsMap.get(fusionKey) : null;
  const singleRow = allSaleRows.find(row =>
    row.saleId === button.dataset.saleId && row.code === button.dataset.code
  );
  const rows = fusedGroup?.items || (singleRow ? [singleRow] : []);
  const uniqueRows = [...new Map(rows.map(row => [`${row.saleId}__${row.code}`, row])).values()]
    .filter(row => row.saleId && row.code && !row.isReadOnly);

  if (uniqueRows.length === 0) {
    showToast("No se pudo identificar el producto para mover");
    return false;
  }

  clearMoveSelection();
  selectedRowsForMove = uniqueRows;
  const renderedRow = button.closest("tr");
  if (renderedRow) renderedRow.classList.add("move-selected-row");
  tableBody.querySelectorAll(".tr-supplier-header.group-ordered[data-batch-key]").forEach(header => {
    header.classList.add("move-drop-target");
  });
  showToast("Pedido seleccionado: arrástralo o elige el pedido proveedor de destino");
  return true;
}

async function moveSelectedRowsToBatch(batchKey) {
  if (!selectedRowsForMove || !batchKey || isSavingMove) return;

  const rowsToMove = selectedRowsForMove.filter(row =>
    resolveSupplierBatch(row).batchKey !== batchKey
  );
  if (rowsToMove.length === 0) {
    clearMoveSelection();
    showToast("Ese producto ya pertenece a este pedido");
    return;
  }

  const rowUpdates = rowsToMove.map(row => ({
    saleId: row.saleId,
    code: row.code,
    changes: {
      fechaPedidoProveedor: batchKey,
      ...(resolveSupplierBatch(row).isPending ? { estado: "Pedido" } : {})
    }
  }));

  isSavingMove = true;
  try {
    await updateMultipleSaleRows(rowUpdates);
    rowsToMove.forEach(row => {
      row.fechaPedidoProveedor = batchKey;
      if (resolveSupplierBatch(row).isPending) row.estado = "Pedido";
    });
    clearMoveSelection();
    applyFilters();
    showToast(`Pedido movido a ${getSupplierBatchTitle(batchKey)} ✓`);
  } catch (error) {
    console.error("Error al mover productos entre pedidos proveedor:", error);
    showToast(`No se pudo mover el pedido: ${error.message}`);
  } finally {
    isSavingMove = false;
  }
}

tableBody.addEventListener("click", event => {
  const moveButton = event.target.closest('[data-action="select-batch-move"]');
  if (moveButton) {
    if (Date.now() - lastMoveDragAt < 500) return;
    event.preventDefault();
    if (selectedRowsForMove) {
      clearMoveSelection();
    } else {
      selectRowsForMove(moveButton);
    }
    return;
  }

  const targetHeader = event.target.closest(".tr-supplier-header.group-ordered[data-batch-key]");
  if (!selectedRowsForMove || !targetHeader || event.target.closest("button, a")) return;
  event.preventDefault();
  moveSelectedRowsToBatch(targetHeader.dataset.batchKey);
});

tableBody.addEventListener("dragstart", event => {
  const moveButton = event.target.closest('[data-action="select-batch-move"]');
  if (!moveButton) return;
  if (!selectRowsForMove(moveButton)) {
    event.preventDefault();
    return;
  }
  event.dataTransfer.effectAllowed = "move";
  event.dataTransfer.setData("text/plain", `${moveButton.dataset.saleId}__${moveButton.dataset.code}`);
});

tableBody.addEventListener("dragover", event => {
  const targetHeader = event.target.closest(".tr-supplier-header.group-ordered[data-batch-key]");
  if (!selectedRowsForMove || !targetHeader) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  tableBody.querySelectorAll(".move-drop-hover").forEach(header => header.classList.remove("move-drop-hover"));
  targetHeader.classList.add("move-drop-hover");
});

tableBody.addEventListener("dragleave", event => {
  const targetHeader = event.target.closest(".tr-supplier-header.group-ordered[data-batch-key]");
  if (targetHeader && !targetHeader.contains(event.relatedTarget)) {
    targetHeader.classList.remove("move-drop-hover");
  }
});

tableBody.addEventListener("drop", event => {
  const targetHeader = event.target.closest(".tr-supplier-header.group-ordered[data-batch-key]");
  if (!selectedRowsForMove || !targetHeader) return;
  event.preventDefault();
  lastMoveDragAt = Date.now();
  moveSelectedRowsToBatch(targetHeader.dataset.batchKey);
});

// 6. Actualizar métricas totales
function updateMetrics(rows) {
  let totalVentas = 0;
  let totalCostos = 0;
  let totalGanancias = 0;
  let totalUnidades = 0;

  rows.forEach(r => {
    totalVentas += r.precioVenta;
    if (resolveSupplierBatch(r).isPending) {
      const eff = getEffectivePendingFinancials(r);
      totalCostos += eff.effectiveCosto;
      totalGanancias += eff.effectiveGanancia;
    } else {
      totalCostos += r.costo;
      totalGanancias += r.ganancia;
    }
    totalUnidades += r.qty;
  });

  const margen = totalVentas > 0 ? ((totalGanancias / totalVentas) * 100).toFixed(1) : "50.0";

  kpiTotalVenta.textContent = formatCLP(totalVentas);
  kpiTotalGanancia.textContent = formatCLP(totalGanancias);
  kpiTotalCosto.textContent = formatCLP(totalCostos);
  kpiTotalUnidades.textContent = totalUnidades;
  kpiMargenMedio.textContent = `${margen}%`;
  kpiFilasMostradas.textContent = `${rows.length} / ${allSaleRows.length}`;
}

// ==========================================================================
// SECCIÓN DE GRÁFICOS Y ANALYTICS (Métricas, Instituciones y Clientes)
// ==========================================================================
let chartTopProductsInstance = null;
let chartTopInstitutionsInstance = null;
let chartTopCustomersInstance = null;

const badgeTotalPerfumes = document.getElementById("badgeTotalPerfumes");
const badgeTotalInstituciones = document.getElementById("badgeTotalInstituciones");
const badgeTotalClientes = document.getElementById("badgeTotalClientes");
const listTopProducts = document.getElementById("listTopProducts");
const listTopInstitutions = document.getElementById("listTopInstitutions");
const listTopCustomers = document.getElementById("listTopCustomers");

function getChartThemeColors() {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  return {
    isDark,
    textColor: isDark ? "#cbd5e1" : "#475569",
    textMuted: isDark ? "#94a3b8" : "#64748b",
    gridColor: isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.06)",
    tooltipBg: isDark ? "#1f242d" : "#0f172a",
    tooltipTitle: "#ffffff",
    tooltipBody: isDark ? "#e2e8f0" : "#f8fafc",
    borderCutoutBg: isDark ? "#181a20" : "#ffffff"
  };
}

function renderAnalyticsDashboard(rows) {
  if (!window.Chart) {
    setTimeout(() => renderAnalyticsDashboard(rows), 200);
    return;
  }

  // Filtrar pedidos no cancelados ni ajustes históricos de solo lectura
  const activeRows = (rows || []).filter(r => {
    if (r.isHistoricalOrderAdjustment) return false;
    const st = (r.estado || "").toLowerCase().trim();
    return st !== "cancelado";
  });

  const theme = getChartThemeColors();

  renderTopProductsAnalytics(activeRows, theme);
  renderTopInstitutionsAnalytics(activeRows, theme);
  renderTopCustomersAnalytics(activeRows, theme);
}

// 1. Gráfico y Ranking: Perfumes Más Vendidos
function renderTopProductsAnalytics(rows, theme) {
  const canvas = document.getElementById("chartTopProducts");
  if (!canvas) return;

  const fragranceMap = new Map();
  rows.forEach(r => {
    const name = (r.fragrance || "Sin nombre").trim();
    const code = (r.code || "").trim();
    const key = name.toLowerCase();

    if (!fragranceMap.has(key)) {
      fragranceMap.set(key, {
        name,
        code,
        qty: 0,
        totalVenta: 0
      });
    }
    const entry = fragranceMap.get(key);
    entry.qty += (Number(r.qty) || 1);
    entry.totalVenta += (Number(r.precioVenta) || 0);
    if (!entry.code && code) entry.code = code;
  });

  const sorted = Array.from(fragranceMap.values()).sort((a, b) => b.qty - a.qty || b.totalVenta - a.totalVenta);

  if (badgeTotalPerfumes) {
    badgeTotalPerfumes.textContent = `${sorted.length} ${sorted.length === 1 ? "fragancia" : "fragancias"}`;
  }

  const topItems = sorted.slice(0, 5);
  const maxQty = sorted[0]?.qty || 1;

  if (listTopProducts) {
    if (topItems.length === 0) {
      listTopProducts.innerHTML = `<div class="ranking-empty">No hay ventas registradas aún</div>`;
    } else {
      listTopProducts.innerHTML = topItems.map((item, idx) => {
        const medalClass = idx === 0 ? "rank-gold" : idx === 1 ? "rank-silver" : idx === 2 ? "rank-bronze" : "";
        const pct = Math.min(100, Math.max(8, Math.round((item.qty / maxQty) * 100)));
        const codeDisplay = item.code && item.code !== "-" ? `(${item.code})` : "";
        return `
          <div class="ranking-row">
            <span class="ranking-pos ${medalClass}">${idx + 1}</span>
            <div class="ranking-details">
              <div class="ranking-label-wrap">
                <span class="ranking-name" title="${item.name}">${item.name} <span class="ranking-sub-label">${codeDisplay}</span></span>
                <span class="ranking-val">${item.qty} un. · ${formatCLP(item.totalVenta)}</span>
              </div>
              <div class="ranking-bar-track">
                <div class="ranking-bar-fill bar-gold" style="width: ${pct}%"></div>
              </div>
            </div>
          </div>
        `;
      }).join("");
    }
  }

  if (chartTopProductsInstance) {
    chartTopProductsInstance.destroy();
    chartTopProductsInstance = null;
  }

  if (topItems.length === 0) return;

  const ctx = canvas.getContext("2d");
  chartTopProductsInstance = new Chart(ctx, {
    type: "bar",
    data: {
      labels: topItems.map(p => p.name.length > 18 ? p.name.substring(0, 16) + "…" : p.name),
      datasets: [{
        label: "Unidades vendidas",
        data: topItems.map(p => p.qty),
        backgroundColor: theme.isDark ? "rgba(212, 175, 55, 0.85)" : "rgba(180, 83, 9, 0.85)",
        borderColor: theme.isDark ? "#d4af37" : "#b45309",
        borderWidth: 1,
        borderRadius: 5,
        maxBarThickness: 24
      }]
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: theme.tooltipBg,
          titleColor: theme.tooltipTitle,
          bodyColor: theme.tooltipBody,
          padding: 8,
          cornerRadius: 6,
          callbacks: {
            title: (items) => {
              const idx = items[0].dataIndex;
              return topItems[idx]?.name || "";
            },
            label: (item) => {
              const entry = topItems[item.dataIndex];
              return ` ${item.parsed.x} unidades vendidas (${formatCLP(entry?.totalVenta || 0)})`;
            }
          }
        }
      },
      scales: {
        x: {
          beginAtZero: true,
          ticks: {
            color: theme.textColor,
            stepSize: 1,
            precision: 0,
            font: { size: 10 }
          },
          grid: {
            color: theme.gridColor
          }
        },
        y: {
          ticks: {
            color: theme.textColor,
            font: { size: 10.5, weight: "500" }
          },
          grid: {
            display: false
          }
        }
      }
    }
  });
}

// 2. Gráfico y Ranking: Instituciones con Más Ventas
function renderTopInstitutionsAnalytics(rows, theme) {
  const canvas = document.getElementById("chartTopInstitutions");
  if (!canvas) return;

  const instMap = new Map();
  let totalInstUnits = 0;

  rows.forEach(r => {
    let inst = (r.institution || "").trim();
    if (!inst || inst === "-" || inst.toLowerCase() === "sin institución" || inst.toLowerCase() === "ninguna") {
      inst = "Venta Directa / Particulares";
    }
    const key = inst.toLowerCase();
    if (!instMap.has(key)) {
      instMap.set(key, {
        displayName: inst,
        qty: 0,
        totalVenta: 0
      });
    }
    const entry = instMap.get(key);
    const q = Number(r.qty) || 1;
    entry.qty += q;
    entry.totalVenta += (Number(r.precioVenta) || 0);
    totalInstUnits += q;
  });

  const sorted = Array.from(instMap.values()).sort((a, b) => b.qty - a.qty || b.totalVenta - a.totalVenta);

  if (badgeTotalInstituciones) {
    badgeTotalInstituciones.textContent = `${sorted.length} ${sorted.length === 1 ? "institución" : "instituciones"}`;
  }

  const topItems = sorted.slice(0, 5);
  const maxQty = sorted[0]?.qty || 1;

  if (listTopInstitutions) {
    if (topItems.length === 0) {
      listTopInstitutions.innerHTML = `<div class="ranking-empty">No hay instituciones registradas aún</div>`;
    } else {
      listTopInstitutions.innerHTML = topItems.map((item, idx) => {
        const medalClass = idx === 0 ? "rank-gold" : idx === 1 ? "rank-silver" : idx === 2 ? "rank-bronze" : "";
        const pctTotal = totalInstUnits > 0 ? Math.round((item.qty / totalInstUnits) * 100) : 0;
        const pctBar = Math.min(100, Math.max(8, Math.round((item.qty / maxQty) * 100)));
        return `
          <div class="ranking-row">
            <span class="ranking-pos ${medalClass}">${idx + 1}</span>
            <div class="ranking-details">
              <div class="ranking-label-wrap">
                <span class="ranking-name" title="${item.displayName}">${item.displayName}</span>
                <span class="ranking-val">${item.qty} un. (${pctTotal}%) · ${formatCLP(item.totalVenta)}</span>
              </div>
              <div class="ranking-bar-track">
                <div class="ranking-bar-fill bar-purple" style="width: ${pctBar}%"></div>
              </div>
            </div>
          </div>
        `;
      }).join("");
    }
  }

  if (chartTopInstitutionsInstance) {
    chartTopInstitutionsInstance.destroy();
    chartTopInstitutionsInstance = null;
  }

  if (topItems.length === 0) return;

  const chartColors = [
    "#8b5cf6", // Morado
    "#d4af37", // Oro
    "#10b981", // Esmeralda
    "#3b82f6", // Azul
    "#ec4899", // Rosa
    "#f97316"  // Naranja
  ];

  const ctx = canvas.getContext("2d");
  chartTopInstitutionsInstance = new Chart(ctx, {
    type: "doughnut",
    data: {
      labels: topItems.map(i => i.displayName.length > 20 ? i.displayName.substring(0, 18) + "…" : i.displayName),
      datasets: [{
        data: topItems.map(i => i.qty),
        backgroundColor: chartColors.slice(0, topItems.length),
        borderColor: theme.borderCutoutBg,
        borderWidth: 2,
        hoverOffset: 4
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "60%",
      plugins: {
        legend: {
          display: true,
          position: "bottom",
          labels: {
            color: theme.textColor,
            boxWidth: 9,
            padding: 6,
            font: { size: 10 }
          }
        },
        tooltip: {
          backgroundColor: theme.tooltipBg,
          titleColor: theme.tooltipTitle,
          bodyColor: theme.tooltipBody,
          padding: 8,
          cornerRadius: 6,
          callbacks: {
            title: (items) => {
              const idx = items[0].dataIndex;
              return topItems[idx]?.displayName || "";
            },
            label: (item) => {
              const entry = topItems[item.dataIndex];
              const pct = totalInstUnits > 0 ? Math.round((entry.qty / totalInstUnits) * 100) : 0;
              return ` ${entry.qty} perfumes (${pct}%) · ${formatCLP(entry.totalVenta)}`;
            }
          }
        }
      }
    }
  });
}

// 3. Gráfico y Ranking: Clientes con Más Pedidos
function renderTopCustomersAnalytics(rows, theme) {
  const canvas = document.getElementById("chartTopCustomers");
  if (!canvas) return;

  const clientMap = new Map();
  rows.forEach(r => {
    const rawName = (r.clientName || "").trim();
    if (!rawName || rawName.toLowerCase() === "cliente" || rawName === "-") return;
    const norm = normalizeCustomerName(rawName);
    if (!norm) return;

    if (!clientMap.has(norm)) {
      clientMap.set(norm, {
        displayName: rawName,
        phone: (r.clientPhone || "").trim(),
        institution: (r.institution || "").trim(),
        qty: 0,
        totalVenta: 0,
        orderIds: new Set()
      });
    }
    const entry = clientMap.get(norm);
    entry.qty += (Number(r.qty) || 1);
    entry.totalVenta += (Number(r.precioVenta) || 0);
    if (r.saleId) entry.orderIds.add(r.saleId);
    if (!entry.phone && r.clientPhone) entry.phone = r.clientPhone.trim();
    if (!entry.institution && r.institution) entry.institution = r.institution.trim();
  });

  const sorted = Array.from(clientMap.values()).sort((a, b) => b.qty - a.qty || b.totalVenta - a.totalVenta);

  if (badgeTotalClientes) {
    badgeTotalClientes.textContent = `${sorted.length} ${sorted.length === 1 ? "cliente" : "clientes"}`;
  }

  const topItems = sorted.slice(0, 5);
  const maxQty = sorted[0]?.qty || 1;

  if (listTopCustomers) {
    if (topItems.length === 0) {
      listTopCustomers.innerHTML = `<div class="ranking-empty">No hay clientes con pedidos registrados aún</div>`;
    } else {
      listTopCustomers.innerHTML = topItems.map((item, idx) => {
        const medalClass = idx === 0 ? "rank-gold" : idx === 1 ? "rank-silver" : idx === 2 ? "rank-bronze" : "";
        const pctBar = Math.min(100, Math.max(8, Math.round((item.qty / maxQty) * 100)));
        const extraLabel = item.institution ? `(${item.institution})` : (item.phone ? `(${item.phone})` : "");
        const ordersText = item.orderIds.size > 1 ? ` · ${item.orderIds.size} compras` : "";
        return `
          <div class="ranking-row">
            <span class="ranking-pos ${medalClass}">${idx + 1}</span>
            <div class="ranking-details">
              <div class="ranking-label-wrap">
                <span class="ranking-name" title="${item.displayName}">${item.displayName} <span class="ranking-sub-label">${extraLabel}</span></span>
                <span class="ranking-val">${item.qty} un.${ordersText} · ${formatCLP(item.totalVenta)}</span>
              </div>
              <div class="ranking-bar-track">
                <div class="ranking-bar-fill bar-green" style="width: ${pctBar}%"></div>
              </div>
            </div>
          </div>
        `;
      }).join("");
    }
  }

  if (chartTopCustomersInstance) {
    chartTopCustomersInstance.destroy();
    chartTopCustomersInstance = null;
  }

  if (topItems.length === 0) return;

  const ctx = canvas.getContext("2d");
  chartTopCustomersInstance = new Chart(ctx, {
    type: "bar",
    data: {
      labels: topItems.map(c => c.displayName.length > 18 ? c.displayName.substring(0, 16) + "…" : c.displayName),
      datasets: [{
        label: "Perfumes pedidos",
        data: topItems.map(c => c.qty),
        backgroundColor: theme.isDark ? "rgba(16, 185, 129, 0.85)" : "rgba(21, 128, 61, 0.85)",
        borderColor: theme.isDark ? "#10b981" : "#15803d",
        borderWidth: 1,
        borderRadius: 5,
        maxBarThickness: 24
      }]
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: theme.tooltipBg,
          titleColor: theme.tooltipTitle,
          bodyColor: theme.tooltipBody,
          padding: 8,
          cornerRadius: 6,
          callbacks: {
            title: (items) => {
              const idx = items[0].dataIndex;
              return topItems[idx]?.displayName || "";
            },
            label: (item) => {
              const entry = topItems[item.dataIndex];
              const instText = entry?.institution ? ` (${entry.institution})` : "";
              return ` ${item.parsed.x} perfumes pedidos${instText} · ${formatCLP(entry?.totalVenta || 0)}`;
            }
          }
        }
      },
      scales: {
        x: {
          beginAtZero: true,
          ticks: {
            color: theme.textColor,
            stepSize: 1,
            precision: 0,
            font: { size: 10 }
          },
          grid: {
            color: theme.gridColor
          }
        },
        y: {
          ticks: {
            color: theme.textColor,
            font: { size: 10.5, weight: "500" }
          },
          grid: {
            display: false
          }
        }
      }
    }
  });
}

// 4. Control de colapso y sincronización del dashboard
function initAnalyticsControls() {
  const btnToggleAnalytics = document.getElementById("btnToggleAnalytics");
  const analyticsSection = document.getElementById("analyticsSection");
  const analyticsBody = document.getElementById("analyticsBody");
  const analyticsGrid = document.getElementById("analyticsGrid");
  const btnToggleAnalyticsText = document.getElementById("btnToggleAnalyticsText");
  const iconToggleAnalytics = document.getElementById("iconToggleAnalytics");

  if (btnToggleAnalytics && (analyticsBody || analyticsGrid)) {
    const isMobile = window.innerWidth <= 768;
    const savedState = localStorage.getItem("notes_analytics_collapsed");
    let isCollapsedInitially;

    if (savedState !== null) {
      // Si el usuario ya eligió contraer o desplegar, respetamos su elección guardada en el navegador
      isCollapsedInitially = savedState === "true";
    } else {
      // Si nunca ha interactuado, en celular inicia minimizado y en computadora abierto
      isCollapsedInitially = isMobile;
    }

    const applyCollapseState = (collapsed) => {
      if (analyticsBody) analyticsBody.classList.toggle("is-collapsed", collapsed);
      if (analyticsGrid) analyticsGrid.classList.toggle("is-collapsed", collapsed);
      if (analyticsSection) analyticsSection.classList.toggle("is-collapsed", collapsed);
      btnToggleAnalytics.setAttribute("aria-expanded", collapsed ? "false" : "true");
      if (btnToggleAnalyticsText) {
        btnToggleAnalyticsText.textContent = collapsed ? "Mostrar análisis" : "Ocultar análisis";
      }
      if (iconToggleAnalytics) {
        iconToggleAnalytics.setAttribute("data-lucide", collapsed ? "chevron-down" : "chevron-up");
      }
      ensureLucideIconsReady();
    };

    applyCollapseState(isCollapsedInitially);

    btnToggleAnalytics.addEventListener("click", () => {
      const isCurrentlyCollapsed = analyticsBody
        ? analyticsBody.classList.contains("is-collapsed")
        : analyticsGrid.classList.contains("is-collapsed");
      const nextCollapsed = !isCurrentlyCollapsed;
      applyCollapseState(nextCollapsed);

      // Guardar permanentemente la preferencia de contraer en el navegador
      localStorage.setItem("notes_analytics_collapsed", nextCollapsed ? "true" : "false");

      if (!nextCollapsed) {
        setTimeout(() => {
          if (chartTopProductsInstance) chartTopProductsInstance.resize();
          if (chartTopInstitutionsInstance) chartTopInstitutionsInstance.resize();
          if (chartTopCustomersInstance) chartTopCustomersInstance.resize();
        }, 80);
      }
    });
  }

  // Observer para cambios de tema (dark/light)
  const themeObserver = new MutationObserver(mutations => {
    mutations.forEach(m => {
      if (m.attributeName === "data-theme") {
        if (allSaleRows && allSaleRows.length > 0) {
          renderAnalyticsDashboard(allSaleRows);
        }
      }
    });
  });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

  window.addEventListener("storage", e => {
    if (e.key === "notes_theme" && allSaleRows && allSaleRows.length > 0) {
      renderAnalyticsDashboard(allSaleRows);
    }
    if (e.key === "notes_sales_updated") {
      applyFilters();
    }
  });
}

// Inicializar controles de analíticas
initAnalyticsControls();

// 7. Manejo de cambios interactivos directos en la tabla
tableBody.addEventListener("change", async event => {
  const target = event.target;
  const action = target.dataset.action;
  if (!action) return;

  const saleId = target.dataset.saleId;
  const code = target.dataset.code;

  if (action === "change-status") {
    const targetRowObj = allSaleRows.find(r => r.saleId === saleId && r.code === code);
    if (targetRowObj?.isReadOnly) return;
    const newStatus = target.value;
    const newSlug = getStatusSlug(newStatus);
    const fusionKey = target.dataset.fusionKey;

    // Actualizar aspecto visual inmediatamente
    target.className = `status-dropdown opt-${newSlug}`;
    const dot = target.parentElement.querySelector(".status-dot");
    if (dot) dot.className = `status-dot dot-${newSlug}`;

    // Si pasa a Recepcionado, resetear el estado de aviso para que quede en NARANJO
    if (newSlug === "recepcionado") {
      if (fusionKey && activeFusedRowsMap.has(fusionKey)) {
        const fusedGroup = activeFusedRowsMap.get(fusionKey);
        (fusedGroup.items || []).forEach(it => {
          setItemReceivedNoticeSent(it, false);
        });
      } else {
        const rowObj = allSaleRows.find(r => r.saleId === saleId && r.code === code);
        if (rowObj) setItemReceivedNoticeSent(rowObj, false);
      }
    }
    if (newSlug === "pedido") {
      if (fusionKey && activeFusedRowsMap.has(fusionKey)) {
        (activeFusedRowsMap.get(fusionKey).items || []).forEach(it => setItemOrderNoticeSent(it, false));
      } else {
        const rowObj = allSaleRows.find(r => r.saleId === saleId && r.code === code);
        if (rowObj) setItemOrderNoticeSent(rowObj, false);
      }
    }

    const tr = target.closest("tr");
    if (tr) {
      const tdPhone = tr.querySelector(".td-phone");
      if (tdPhone) {
        const targetRow = (fusionKey && activeFusedRowsMap.has(fusionKey))
          ? activeFusedRowsMap.get(fusionKey)
          : allSaleRows.find(r => r.saleId === saleId && r.code === code);
        if (targetRow) {
          targetRow.estado = newStatus;
          if (newSlug === "recepcionado") {
            targetRow.avisoRecepcionEnviado = false;
          }
          tdPhone.innerHTML = renderPhoneCell(targetRow.clientPhone, targetRow);
          ensureLucideIconsReady();
        }
      }
    }

    if (fusionKey && activeFusedRowsMap.has(fusionKey)) {
      const fusedGroup = activeFusedRowsMap.get(fusionKey);
      const items = fusedGroup.items || [];
      const updates = [];

      items.forEach(it => {
        let updateFields = { estado: newStatus };
        if (newSlug === "recepcionado") {
          updateFields.avisoRecepcionEnviado = false;
          it.avisoRecepcionEnviado = false;
        }
        if (newSlug === "pedido") {
          updateFields.avisoPedidoEnviado = false;
          it.avisoPedidoEnviado = false;
        }
        if (newSlug === "pedido" && !it.fechaPedidoProveedor) {
          const siblingWithBatch = allSaleRows.find(r => r.saleId === it.saleId && r.fechaPedidoProveedor);
          if (siblingWithBatch) {
            it.fechaPedidoProveedor = siblingWithBatch.fechaPedidoProveedor;
            it.idPedidoProveedor = siblingWithBatch.idPedidoProveedor;
            updateFields.fechaPedidoProveedor = siblingWithBatch.fechaPedidoProveedor;
            updateFields.idPedidoProveedor = siblingWithBatch.idPedidoProveedor;
          }
        }
        it.estado = newStatus;
        const inAll = allSaleRows.find(r => r.saleId === it.saleId && r.code === it.code);
        if (inAll) {
          inAll.estado = newStatus;
          if (newSlug === "recepcionado") {
            inAll.avisoRecepcionEnviado = false;
          }
          if (newSlug === "pedido") {
            inAll.avisoPedidoEnviado = false;
          }
          if (updateFields.fechaPedidoProveedor) {
            inAll.fechaPedidoProveedor = updateFields.fechaPedidoProveedor;
            inAll.idPedidoProveedor = updateFields.idPedidoProveedor;
          }
        }
        updates.push({
          saleId: it.saleId,
          code: it.code,
          changes: updateFields
        });
      });

      renderAnalyticsDashboard(allSaleRows);
      try {
        localStorage.setItem("notes_sales_updated", Date.now().toString());
      } catch (e) {}

      try {
        await updateMultipleSaleRows(updates);
        showToast(newSlug === "faltante" ? `Estado cambiado a "Faltante" en ${items.length} productos ✓` : `Estado cambiado a "${newStatus}" en ${items.length} productos ✓`);
        applyFilters();
      } catch (err) {
        alert("Error al actualizar estado en Firestore: " + err.message);
      }
      return;
    }

    let updateFields = { estado: newStatus };
    if (newSlug === "recepcionado") {
      updateFields.avisoRecepcionEnviado = false;
    }
    if (newSlug === "pedido") {
      updateFields.avisoPedidoEnviado = false;
    }

    // Si se pasa a Pedido y no tiene fechaPedidoProveedor, heredar lote de algún ítem hermano de la misma venta
    if (newSlug === "pedido") {
      const targetRow = allSaleRows.find(r => r.saleId === saleId && r.code === code);
      if (targetRow && !targetRow.fechaPedidoProveedor) {
        const siblingWithBatch = allSaleRows.find(r => r.saleId === saleId && r.fechaPedidoProveedor);
        if (siblingWithBatch) {
          targetRow.fechaPedidoProveedor = siblingWithBatch.fechaPedidoProveedor;
          targetRow.idPedidoProveedor = siblingWithBatch.idPedidoProveedor;
          updateFields.fechaPedidoProveedor = siblingWithBatch.fechaPedidoProveedor;
          updateFields.idPedidoProveedor = siblingWithBatch.idPedidoProveedor;
        }
      }
    }

    // Actualizar en el modelo local
    allSaleRows.forEach(r => {
      if (r.saleId === saleId && r.code === code) {
        r.estado = newStatus;
        if (newSlug === "recepcionado") {
          r.avisoRecepcionEnviado = false;
        }
        if (newSlug === "pedido") {
          r.avisoPedidoEnviado = false;
        }
        if (updateFields.fechaPedidoProveedor) {
          r.fechaPedidoProveedor = updateFields.fechaPedidoProveedor;
          r.idPedidoProveedor = updateFields.idPedidoProveedor;
        }
      }
    });

    renderAnalyticsDashboard(allSaleRows);
    try {
      localStorage.setItem("notes_sales_updated", Date.now().toString());
    } catch (e) {}

    try {
      await updateSaleRow(saleId, code, updateFields);
      showToast(newSlug === "faltante" ? `Estado cambiado a "Faltante" (excluido del pedido y mantenido en Pendientes) ✓` : `Estado cambiado a "${newStatus}" ✓`);
      applyFilters();
    } catch (err) {
      alert("Error al actualizar estado en Firestore: " + err.message);
    }
  } else if (action === "toggle-paid") {
    const isPaid = target.checked;

    allSaleRows.forEach(r => {
      if (r.saleId === saleId && r.code === code) {
        r.pagado = isPaid;
      }
    });

    try {
      await updateSaleRow(saleId, code, { pagado: isPaid });
      showToast(isPaid ? "Marcado como Pagado (True) ✓" : "Marcado como Por Cobrar (False)");
      applyFilters();
    } catch (err) {
      alert("Error al actualizar pago en Firestore: " + err.message);
      target.checked = !isPaid;
    }
  } else if (action === "toggle-confirmed") {
    const isConfirmed = target.checked;

    allSaleRows.forEach(r => {
      if (r.saleId === saleId && r.code === code) {
        r.confirmado = isConfirmed;
      }
    });

    try {
      await updateSaleRow(saleId, code, { confirmado: isConfirmed });
      showToast(isConfirmed ? "Pago Interno marcado (True) ✓" : "Pago Interno desmarcado (False)");
    } catch (err) {
      alert("Error al actualizar pago interno en Firestore: " + err.message);
      target.checked = !isConfirmed;
    }
  } else if (action === "mark-paid-direct") {
    const fusionKey = target.dataset.fusionKey;
    if (fusionKey && activeFusedRowsMap.has(fusionKey)) {
      const fused = activeFusedRowsMap.get(fusionKey);
      const items = fused.items || [];
      const updates = [];
      items.forEach(it => {
        it.pagado = true;
        it.montoPagado = it.precioVenta;
        it.saldoPendiente = 0;
        const inAll = allSaleRows.find(r => r.saleId === it.saleId && r.code === it.code);
        if (inAll) {
          inAll.pagado = true;
          inAll.montoPagado = inAll.precioVenta;
          inAll.saldoPendiente = 0;
        }
        updates.push({
          saleId: it.saleId,
          code: it.code,
          changes: { pagado: true, montoPagado: it.precioVenta, saldoPendiente: 0 }
        });
      });
      fused.pagado = true;
      fused.montoPagado = fused.precioVenta;
      fused.saldoPendiente = 0;
      applyFilters();
      showToast("¡Venta marcada como Pagada! Retirada de faltantes ✓");
      try {
        await updateMultipleSaleRows(updates);
        localStorage.setItem("notes_sales_updated", Date.now().toString());
      } catch (err) {
        alert("Error al actualizar pago en Firestore: " + err.message);
      }
      return;
    }

    allSaleRows.forEach(r => {
      if (r.saleId === saleId && r.code === code) {
        r.pagado = true;
        r.montoPagado = r.precioVenta;
        r.saldoPendiente = 0;
      }
    });

    try {
      await updateSaleRow(saleId, code, { pagado: true, montoPagado: allSaleRows.find(r => r.saleId === saleId && r.code === code)?.precioVenta || 0, saldoPendiente: 0 });
      showToast("¡Venta marcada como Pagada! Eliminada de la lista de faltantes ✓");
      applyFilters();
    } catch (err) {
      alert("Error al actualizar pago en Firestore: " + err.message);
    }
  }
});

// ==========================================================================
// 7.1 CONTROL Y GESTIÓN DE LOTES / PEDIDOS AL PROVEEDOR
// ==========================================================================
const activeBatchSummaryItemsMap = new Map();

// Extrae el resumen de perfumes pendientes agrupados por Código, Formato (ml) y condición de costo (Pagado vs Canje/Regalo)
function getPendingSummaryItems(forceTuesday = null) {
  const pendingRows = allSaleRows.filter(r => resolveSupplierBatch(r).isPending);
  const summaryMap = new Map();

  pendingRows.forEach(r => {
    const isCancelled = getStatusSlug(r.estado) === "cancelado";
    const eff = getEffectivePendingFinancials(r, forceTuesday);
    const isGiftOrCanje = !isCancelled && isRowSupplierGiftOrCanje(r, eff.effectiveUnitCost);
    const isClientGift = Boolean(r.esRegaloCliente || Number(r.precioVenta) === 0);
    const costBucket = isCancelled ? "CANCELLED" : (isGiftOrCanje ? "CANJE" : `PAID_${eff.effectiveUnitCost}`);
    const key = `${r.code}___${r.size}___${costBucket}`;

    if (!summaryMap.has(key)) {
      summaryMap.set(key, {
        key: key,
        code: r.code,
        size: r.size,
        fragrance: r.fragrance || "",
        totalQty: 0,
        unitCost: isCancelled ? 0 : eff.effectiveUnitCost,
        baseUnitCost: isCancelled ? 0 : eff.baseUnitCost,
        costSource: eff.costSource,
        hasCustomCost: !isCancelled && eff.hasCustomCost,
        isGiftOrCanje: isGiftOrCanje,
        isCancelled: isCancelled,
        hasClientGift: false,
        totalCost: 0,
        rows: []
      });
    }
    const item = summaryMap.get(key);
    item.totalQty += eff.qty;
    if (!isCancelled) item.totalCost += eff.effectiveCosto;
    if (isClientGift) item.hasClientGift = true;
    if (!isCancelled && eff.hasCustomCost) item.hasCustomCost = true;
    item.rows.push(r);
  });

  const items = Array.from(summaryMap.values()).map(item => {
    const inCart = !item.isCancelled && item.rows.length > 0 && item.rows.every(r => getStatusSlug(r.estado) === "encarrito");
    const isFaltante = item.rows.length > 0 && item.rows.every(r => getStatusSlug(r.estado) === "faltante");
    return {
      ...item,
      inCart: inCart,
      isFaltante: isFaltante,
      cancelledQty: item.isCancelled ? item.totalQty : 0,
      supplierQty: item.isCancelled ? 0 : item.totalQty
    };
  });

  // Ordenar por código (numérico) y dejar pagados antes que canjes/regalos del mismo producto
  items.sort((a, b) => {
    const codeCmp = a.code.localeCompare(b.code, undefined, { numeric: true });
    if (codeCmp !== 0) return codeCmp;
    if (a.isGiftOrCanje !== b.isGiftOrCanje) return a.isGiftOrCanje ? 1 : -1;
    return (b.unitCost || 0) - (a.unitCost || 0);
  });
  return items;
}

function updateBatchModalTotalsPreview() {
  const listEl = document.getElementById("batchModalItemsList");
  const totalCostEl = document.getElementById("batchModalTotalCost");
  const totalCostLabelEl = document.getElementById("batchModalTotalCostLabel");
  const shippingNoteEl = document.getElementById("batchModalShippingNote");
  if (!listEl || !totalCostEl) return;

  const inputs = Array.from(listEl.querySelectorAll(".batch-cost-input"));
  const hasCartItems = Array.from(listEl.querySelectorAll(".batch-item-row")).some(row => row.classList.contains("in-cart"));

  let estimatedTotal = 0;
  inputs.forEach(inp => {
    const rowEl = inp.closest(".batch-item-row");
    if (!rowEl) return;
    if (hasCartItems && !rowEl.classList.contains("in-cart")) return;
    const qty = Math.max(1, Number(inp.dataset.qty) || 1);
    const unitVal = Math.max(0, Math.round(Number(inp.value) || 0));
    estimatedTotal += unitVal * qty;

    const subEl = rowEl.querySelector(".batch-cost-sub");
    if (subEl && qty > 1 && unitVal > 0) {
      subEl.textContent = `Sub: ${formatCLP(unitVal * qty)}`;
    }
  });

  if (totalCostLabelEl) {
    totalCostLabelEl.textContent = hasCartItems ? "En Carrito Prov.:" : "Total Prov. Est.:";
  }
  totalCostEl.textContent = formatCLP(estimatedTotal);

  if (shippingNoteEl) {
    const minShipping = Number(currentBalancesConfig?.envioGratisMinimo) || 120000;
    const shippingFeeAmt = Number(currentBalancesConfig?.costoEnvioFijo) || 6000;
    if (estimatedTotal === 0) {
      shippingNoteEl.innerHTML = `<span style="color: #16a34a; font-weight: 600;">🎁 Solo canjes / regalos ($0 proveedor)</span>`;
    } else if (estimatedTotal >= minShipping) {
      shippingNoteEl.innerHTML = `<span style="color: #16a34a; font-weight: 600;">🎉 Envío gratis alcanzado (Meta: ${formatCLP(minShipping)})</span>`;
    } else {
      const diff = minShipping - estimatedTotal;
      shippingNoteEl.innerHTML = `<span>🚚 Falta <strong>${formatCLP(diff)}</strong> para envío gratis (Flete: ${formatCLP(shippingFeeAmt)})</span>`;
    }
  }
}

// Renderizar el modal interactivo con el resumen de perfumes pendientes
function renderSupplierBatchModal(syncTuesdayFromDate = false) {
  const modalEl = document.getElementById("modalSupplierBatch");
  if (!modalEl) return;

  const dateInput = document.getElementById("batchSupplierDate");
  const chosenDate = (dateInput && dateInput.value) ? dateInput.value : getLocalTodayStr();
  const d = new Date(chosenDate + "T12:00:00");
  const isTue = (d.getDay() === 2);
  const cbTuesday = document.getElementById("batchModalTuesdayDiscount");

  if (cbTuesday && syncTuesdayFromDate) {
    if (chosenDate === getLocalTodayStr()) {
      cbTuesday.checked = isPendingTuesdayDiscountActive();
    } else {
      cbTuesday.checked = isTue || tuesdayBatches.has(chosenDate);
    }
  }

  const useTuesday = cbTuesday ? cbTuesday.checked : isPendingTuesdayDiscountActive();
  const discountPct = Number(currentBalancesConfig?.descuentoMartesPorcentaje) || 10;
  const badgeDiscount = document.getElementById("batchModalDiscountBadge");
  if (badgeDiscount) {
    badgeDiscount.textContent = `-${discountPct}% proveedor`;
  }
  const tuesdayLabel = document.getElementById("batchModalTuesdayLabel");
  if (tuesdayLabel) {
    tuesdayLabel.textContent = `¿Pedido en Martes? (Aplica descuento del ${discountPct}% del proveedor)`;
  }

  const summaryItems = getPendingSummaryItems(useTuesday);
  activeBatchSummaryItemsMap.clear();
  summaryItems.forEach(it => activeBatchSummaryItemsMap.set(it.key, it));

  const totalUnitsEl = document.getElementById("batchModalTotalUnits");
  const cartUnitsEl = document.getElementById("batchModalCartUnits");
  const pendingUnitsEl = document.getElementById("batchModalPendingUnits");
  const cancelledUnitsEl = document.getElementById("batchModalCancelledUnits");
  const listEl = document.getElementById("batchModalItemsList");
  const btnFinalizeText = document.getElementById("btnConfirmBatchText");

  const totalUnits = summaryItems.reduce((acc, it) => acc + it.supplierQty, 0);
  const cartUnits = summaryItems.filter(it => it.inCart).reduce((acc, it) => acc + it.supplierQty, 0);
  const pendingUnits = totalUnits - cartUnits;
  const cancelledUnits = summaryItems.reduce((acc, it) => acc + it.cancelledQty, 0);

  if (totalUnitsEl) totalUnitsEl.textContent = `${totalUnits} un.`;
  if (cartUnitsEl) cartUnitsEl.textContent = `${cartUnits} un.`;
  if (pendingUnitsEl) pendingUnitsEl.textContent = `${pendingUnits} un.`;
  if (cancelledUnitsEl) cancelledUnitsEl.textContent = `${cancelledUnits} un.`;
  if (btnConfirmBatch) btnConfirmBatch.disabled = totalUnits === 0 && cancelledUnits === 0;

  if (btnFinalizeText) {
    if (cartUnits > 0) {
      btnFinalizeText.textContent = `Finalizar (${cartUnits} un.)`;
    } else {
      btnFinalizeText.textContent = "Finalizar";
    }
  }

  if (listEl) {
    if (summaryItems.length === 0) {
      listEl.innerHTML = `
        <div style="text-align: center; padding: 30px 15px; color: var(--text-muted); font-size: 0.86rem;">
          No hay perfumes pendientes por pedir al proveedor.
        </div>
      `;
    } else {
      listEl.innerHTML = summaryItems.map(item => {
        const hasFaltante = item.rows.some(r => getStatusSlug(r.estado) === "faltante");
        const rowClasses = [
          "batch-item-row",
          item.isCancelled ? "is-cancelled" : (item.inCart ? "in-cart" : (item.isFaltante ? "is-faltante" : "is-pending")),
          item.isGiftOrCanje ? "is-gift-item" : ""
        ].filter(Boolean).join(" ");

        const inputClasses = [
          "batch-cost-input",
          item.isGiftOrCanje ? "is-zero-cost" : (item.hasCustomCost ? "is-custom-cost" : "")
        ].filter(Boolean).join(" ");

        let subLabel = "";
        if (item.isCancelled) {
          subLabel = "No se pide al proveedor";
        } else if (item.isGiftOrCanje) {
          subLabel = "Sin costo ($0)";
        } else if (item.totalQty > 1) {
          subLabel = `Sub: ${formatCLP(item.totalCost)}`;
        } else if (item.costSource === "tuesday") {
          subLabel = `Norm: ${formatCLP(item.baseUnitCost)} (-${discountPct}%)`;
        } else if (item.hasCustomCost) {
          subLabel = `Norm: ${formatCLP(item.baseUnitCost)}`;
        }

        return `
        <div class="${rowClasses}" data-key="${escapeAttr(item.key)}">
          <div class="batch-col-code">
            <span class="code-chip" title="${escapeAttr(item.fragrance)}">${escapeAttr(item.code)}</span>
          </div>
          <div class="batch-col-name">
            <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
              <strong class="item-name" style="font-size: 0.84rem; color: var(--text-title);" title="${escapeAttr(item.fragrance)}">${escapeAttr(item.fragrance)}</strong>
              ${item.isCancelled ? `<span class="badge-cancelled-item">Cancelado</span>` : ''}
              ${item.isGiftOrCanje ? `<span class="badge-canje-modal" title="Canje de puntos o regalo del proveedor ($0) — no pedir como producto pagado">🎁 CANJE / REGALO ($0)</span>` : ''}
              ${item.hasClientGift ? `<span class="badge-regalo-cliente-modal" title="Regalo para el cliente ($0 venta)">✨ Regalo cliente</span>` : ''}
              ${hasFaltante ? `<span class="badge-faltante-item" style="font-size: 0.68rem; color: #dc2626; background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.25); padding: 1px 6px; border-radius: 4px; font-weight: 700;">Faltante</span>` : ''}
            </div>
          </div>
          <div class="batch-col-size">
            <span class="size-tag">${escapeAttr(item.size)}</span>
          </div>
          <div class="batch-col-qty">
            <strong class="qty-badge">${item.totalQty} un.</strong>
          </div>
          <div class="batch-col-cost">
            ${item.isCancelled ? `
              <span class="badge-cancelled-item">Cancelado — $0</span>
            ` : `
              <div class="batch-cost-input-wrap">
                <input type="number" min="0" step="100" class="${inputClasses}" data-action="batch-item-cost-input" data-key="${escapeAttr(item.key)}" data-qty="${item.totalQty}" value="${item.unitCost}" title="Costo unitario proveedor (puedes editar si tiene un descuento mayor o poner 0 si es canje/regalo)">
                ${item.hasCustomCost ? `<button type="button" class="btn-reset-item-cost" data-action="batch-reset-item-cost" data-key="${escapeAttr(item.key)}" title="Restablecer costo automático">↺</button>` : ''}
              </div>
              ${subLabel ? `<span class="batch-cost-sub">${subLabel}</span>` : ''}
            `}
          </div>
          <div class="batch-col-action">
            ${!item.isCancelled ? `
            <button type="button" class="btn-cart-icon-toggle ${item.inCart ? 'state-cart' : 'state-pending'}" data-action="toggle-item-cart" data-key="${escapeAttr(item.key)}" title="${item.inCart ? 'En Carrito (clic para volver a Pendiente)' : 'Pasar a Carrito'}" aria-label="${item.inCart ? 'Quitar del carrito' : 'Pasar a Carrito'}">
              <i data-lucide="shopping-cart" style="width: 15px; height: 15px;"></i>
            </button>
            <button type="button" class="btn-faltante-toggle ${item.isFaltante ? 'is-active' : ''}" data-action="toggle-item-faltante" data-key="${escapeAttr(item.key)}" title="${item.isFaltante ? 'Quitar Faltante (volver a Pendiente)' : 'Marcar como Faltante'}">
              <i data-lucide="alert-triangle" style="width: 12px; height: 12px;"></i>
              <span>Faltante</span>
            </button>
            ${item.isFaltante ? `
              <button type="button" class="btn-missing-whatsapp" data-action="open-missing-product" data-key="${escapeAttr(item.key)}" title="Consultar al cliente por WhatsApp y elegir alternativas">
                <i data-lucide="message-circle" style="width: 12px; height: 12px;"></i>
                <span>Cliente</span>
              </button>
            ` : ''}
            ` : `<span class="badge-cancelled-item">Solo cantidad cancelada</span>`}
          </div>
        </div>
      `;
      }).join("");
    }
  }

  updateBatchModalTotalsPreview();
  ensureLucideIconsReady();
}

// Abrir modal de resumen al presionar el botón "Pasar a Pedido Proveedor"
document.addEventListener("click", event => {
  const btn = event.target.closest("#btnOpenBatchModal");
  if (!btn) return;

  const pendingRows = allSaleRows.filter(r => resolveSupplierBatch(r).isPending);
  if (pendingRows.length === 0) {
    showToast("No hay perfumes pendientes por pedir al proveedor");
    return;
  }

  const dateInput = document.getElementById("batchSupplierDate");
  if (dateInput && !dateInput.value) {
    dateInput.value = getLocalTodayStr();
  }

  renderSupplierBatchModal(true);

  const modalEl = document.getElementById("modalSupplierBatch");
  if (modalEl) modalEl.hidden = false;
  ensureLucideIconsReady();
});

// Mostrar detalle de flete y envío gratis al hacer clic/tap en la insignia móvil
document.addEventListener("click", event => {
  const badge = event.target.closest('[data-action="show-shipping-info"]');
  if (!badge) return;
  const msg = badge.dataset.shippingInfo;
  if (msg) showToast(msg);
});

// Toggle descuento de Martes en la cabecera de PENDIENTES
document.addEventListener("change", event => {
  const toggle = event.target.closest("#togglePendingTuesdayDiscount");
  if (!toggle) return;

  setPendingTuesdayDiscountActive(toggle.checked);
  applyFilters();
  const discountPct = Number(currentBalancesConfig?.descuentoMartesPorcentaje) || 10;
  showToast(toggle.checked
    ? `Descuento Martes (-${discountPct}%) aplicado en Pendientes ✓`
    : "Mostrando costos normales de catálogo en Pendientes");
});

// Edición inline de costo unitario directamente en la tabla de PENDIENTES
document.addEventListener("click", event => {
  const editBtn = event.target.closest('[data-action="edit-pending-cost"]');
  if (editBtn) {
    const wrap = editBtn.closest(".pending-cost-cell-wrap");
    if (!wrap) return;
    const saleId = editBtn.dataset.saleId || "";
    const code = editBtn.dataset.code || "";
    const size = editBtn.dataset.size || "";
    const currentUnitCost = Number(editBtn.dataset.currentUnitCost) || 0;

    wrap.innerHTML = `
      <form class="pending-cost-inline-form" data-sale-id="${escapeAttr(saleId)}" data-code="${escapeAttr(code)}" data-size="${escapeAttr(size)}">
        <input type="number" min="0" step="100" class="pending-cost-inline-input" value="${currentUnitCost}" aria-label="Costo unitario proveedor">
        <button type="submit" class="btn-inline-cost-action save" title="Guardar costo">✓</button>
        <button type="button" class="btn-inline-cost-action cancel" data-action="cancel-pending-cost" title="Cancelar">✕</button>
      </form>
    `;
    const input = wrap.querySelector(".pending-cost-inline-input");
    if (input) {
      input.focus();
      input.select();
    }
    return;
  }

  if (event.target.closest('[data-action="cancel-pending-cost"]')) {
    applyFilters();
    return;
  }

  const resetBtn = event.target.closest('[data-action="reset-pending-cost"]');
  if (resetBtn) {
    clearPendingCustomCost(resetBtn.dataset.saleId, resetBtn.dataset.code, resetBtn.dataset.size);
    applyFilters();
    showToast("Costo restablecido al valor automático ✓");
  }
});

document.addEventListener("submit", event => {
  const form = event.target.closest(".pending-cost-inline-form");
  if (!form) return;
  event.preventDefault();

  const input = form.querySelector(".pending-cost-inline-input");
  const rawVal = input ? input.value.trim() : "";
  if (rawVal === "" || isNaN(Number(rawVal)) || Number(rawVal) < 0) {
    applyFilters();
    return;
  }

  setPendingCustomCost(form.dataset.saleId, form.dataset.code, form.dataset.size, Number(rawVal));
  applyFilters();
  showToast("Costo unitario ajustado solo para Pendientes ✓");
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape" && event.target.closest(".pending-cost-inline-input")) {
    applyFilters();
  }
});

// Listener de cambio de fecha y checkbox de descuento martes en el modal de pedido proveedor
const batchSupplierDateInput = document.getElementById("batchSupplierDate");
if (batchSupplierDateInput) {
  batchSupplierDateInput.addEventListener("change", () => {
    renderSupplierBatchModal(true);
  });
}

const batchModalTuesdayCheckbox = document.getElementById("batchModalTuesdayDiscount");
if (batchModalTuesdayCheckbox) {
  batchModalTuesdayCheckbox.addEventListener("change", () => {
    setPendingTuesdayDiscountActive(batchModalTuesdayCheckbox.checked);
    renderSupplierBatchModal(false);
    applyFilters();
  });
}

// Edición en vivo del costo unitario desde el modal "Pasar Pedido a Proveedor"
document.addEventListener("input", event => {
  if (event.target.closest('[data-action="batch-item-cost-input"]')) {
    updateBatchModalTotalsPreview();
  }
});

document.addEventListener("change", event => {
  const inp = event.target.closest('[data-action="batch-item-cost-input"]');
  if (!inp) return;

  const key = inp.dataset.key;
  const targetItem = activeBatchSummaryItemsMap.get(key);
  if (!targetItem) return;

  const rawVal = inp.value.trim();
  const parsed = rawVal === "" ? targetItem.baseUnitCost : Math.max(0, Math.round(Number(rawVal) || 0));

  targetItem.rows.forEach(r => {
    setPendingCustomCost(r.saleId, r.code, r.size, parsed);
  });

  renderSupplierBatchModal(false);
  applyFilters();
});

document.addEventListener("click", event => {
  const resetBtn = event.target.closest('[data-action="batch-reset-item-cost"]');
  if (!resetBtn) return;

  const key = resetBtn.dataset.key;
  const targetItem = activeBatchSummaryItemsMap.get(key);
  if (!targetItem) return;

  targetItem.rows.forEach(r => {
    clearPendingCustomCost(r.saleId, r.code, r.size);
  });

  renderSupplierBatchModal(false);
  applyFilters();
});

async function updateBatchSummaryItemStatus(targetItem, nextStatus, toastMsg = "") {
  if (!targetItem) return;

  targetItem.rows.forEach(r => {
    r.estado = nextStatus;
  });

  renderSupplierBatchModal(false);
  applyFilters();
  if (toastMsg) showToast(toastMsg);

  try {
    const rowUpdates = targetItem.rows.map(r => ({
      saleId: r.saleId,
      code: r.code,
      size: r.size,
      changes: { estado: nextStatus }
    }));
    await updateMultipleSaleRows(rowUpdates);
  } catch (err) {
    console.error("Error al actualizar estado en Firestore:", err);
    showToast("Error al sincronizar con Firestore: " + err.message);
  }
}

// Modificar el estado de un perfume individual (Pendiente <-> En Carrito / Faltante)
document.addEventListener("click", async event => {
  const cartBtn = event.target.closest('[data-action="toggle-item-cart"]');
  if (cartBtn) {
    const key = cartBtn.dataset.key;
    const targetItem = activeBatchSummaryItemsMap.get(key) || getPendingSummaryItems().find(it => it.key === key);
    if (!targetItem) return;
    const nextStatus = targetItem.inCart ? "Pendiente" : "en carrito";
    await updateBatchSummaryItemStatus(targetItem, nextStatus);
    return;
  }

  const faltanteBtn = event.target.closest('[data-action="toggle-item-faltante"]');
  if (faltanteBtn) {
    const key = faltanteBtn.dataset.key;
    const targetItem = activeBatchSummaryItemsMap.get(key) || getPendingSummaryItems().find(it => it.key === key);
    if (!targetItem) return;
    const nextStatus = targetItem.isFaltante ? "Pendiente" : "Faltante";
    const msg = nextStatus === "Faltante"
      ? `${targetItem.code} marcado como Faltante ✓`
      : `${targetItem.code} vuelto a Pendiente ✓`;
    await updateBatchSummaryItemStatus(targetItem, nextStatus, msg);
    if (nextStatus === "Faltante") {
      openMissingProductModal(targetItem);
    }
  }

  const missingClientBtn = event.target.closest('[data-action="open-missing-product"]');
  if (missingClientBtn) {
    const key = missingClientBtn.dataset.key;
    const targetItem = activeBatchSummaryItemsMap.get(key) || getPendingSummaryItems().find(it => it.key === key);
    if (targetItem) openMissingProductModal(targetItem);
  }
});

// Botón rápido: Pasar todos los perfumes a Carrito
document.addEventListener("click", async event => {
  if (!event.target.closest("#btnBatchMarkAllCart")) return;

  const summaryItems = getPendingSummaryItems();
  const rowUpdates = [];

  summaryItems.forEach(it => {
    if (it.isCancelled) return;
    it.rows.forEach(r => {
      if (getStatusSlug(r.estado) !== "encarrito") {
        r.estado = "en carrito";
        rowUpdates.push({
          saleId: r.saleId,
          code: r.code,
          size: r.size,
          changes: { estado: "en carrito" }
        });
      }
    });
  });

  renderSupplierBatchModal(false);
  applyFilters();

  if (rowUpdates.length > 0) {
    try {
      await updateMultipleSaleRows(rowUpdates);
      showToast("Todos los perfumes marcados en Carrito ✓");
    } catch (err) {
      console.error("Error al sincronizar:", err);
    }
  }
});

// Botón rápido: Pasar todos los perfumes a Pendiente
document.addEventListener("click", async event => {
  if (!event.target.closest("#btnBatchMarkAllPending")) return;

  const summaryItems = getPendingSummaryItems();
  const rowUpdates = [];

  summaryItems.forEach(it => {
    if (it.isCancelled) return;
    it.rows.forEach(r => {
      if (getStatusSlug(r.estado) === "encarrito") {
        r.estado = "Pendiente";
        rowUpdates.push({
          saleId: r.saleId,
          code: r.code,
          size: r.size,
          changes: { estado: "Pendiente" }
        });
      }
    });
  });

  renderSupplierBatchModal(false);
  applyFilters();

  if (rowUpdates.length > 0) {
    try {
      await updateMultipleSaleRows(rowUpdates);
      showToast("Todos los perfumes vueltos a Pendiente ✓");
    } catch (err) {
      console.error("Error al sincronizar:", err);
    }
  }
});

// Botón Finalizar: Guarda como nuevo pedido en el historial en modo Pedido
const btnConfirmBatch = document.getElementById("btnConfirmSupplierBatch");
if (btnConfirmBatch) {
  btnConfirmBatch.addEventListener("click", async () => {
    const pendingRows = allSaleRows.filter(r => resolveSupplierBatch(r).isPending);
    if (pendingRows.length === 0) {
      const m = document.getElementById("modalSupplierBatch");
      if (m) m.hidden = true;
      showToast("No hay perfumes para agregar al lote");
      return;
    }

    const cancelledRows = pendingRows.filter(r => getStatusSlug(r.estado) === "cancelado");
    const activePendingRows = pendingRows.filter(r => getStatusSlug(r.estado) !== "cancelado");
    let activeRowsToFinalize = activePendingRows.filter(r => getStatusSlug(r.estado) === "encarrito");

    // Si no hay ninguna marcada en carrito, consultar si desea pasar todos los pendientes
    if (activeRowsToFinalize.length === 0 && activePendingRows.length > 0) {
      const pendingUnits = activePendingRows.reduce((sum, r) => sum + (Number(r.qty) || 1), 0);
      const confirmAll = confirm(`No has marcado perfumes en carrito. ¿Deseas finalizar y pasar todas las ${pendingUnits} unidades activas al nuevo Pedido Proveedor?`);
      if (!confirmAll) return;
      activeRowsToFinalize = activePendingRows;
    }
    const rowsToFinalize = [...activeRowsToFinalize, ...cancelledRows];

    const dateInput = document.getElementById("batchSupplierDate");
    const chosenDate = (dateInput && dateInput.value) ? dateInput.value : getLocalTodayStr();
    const batchId = "PROV-" + chosenDate;
    const cbTuesday = document.getElementById("batchModalTuesdayDiscount");
    const isTuesdayChecked = Boolean(cbTuesday && cbTuesday.checked);

    btnConfirmBatch.disabled = true;
    btnConfirmBatch.innerHTML = `<i data-lucide="loader" class="spin"></i> Guardando nuevo pedido...`;
    ensureLucideIconsReady();

    try {
      const rowUpdates = [];
      const seenConfirmKeys = new Set();

      rowsToFinalize.forEach(r => {
        const key = `${r.saleId}_${r.code}_${r.size}`;
        if (seenConfirmKeys.has(key)) return;
        seenConfirmKeys.add(key);

        if (getStatusSlug(r.estado) === "cancelado") {
          r.fechaPedidoProveedor = chosenDate;
          r.idPedidoProveedor = batchId;
          rowUpdates.push({
            saleId: r.saleId,
            code: r.code,
            size: r.size,
            changes: {
              fechaPedidoProveedor: chosenDate,
              idPedidoProveedor: batchId
            }
          });
          return;
        }

        const eff = getEffectivePendingFinancials(r, isTuesdayChecked);
        const qty = eff.qty;
        const unitPrice = Math.round((Number(r.precioVenta) || 0) / qty);
        const finalUnitCost = eff.effectiveUnitCost;
        const finalUnitProfit = Math.max(0, unitPrice - finalUnitCost);
        const appliedTuesday = Boolean(isTuesdayChecked && !eff.hasCustomCost && eff.baseUnitCost > 0 && finalUnitCost < eff.baseUnitCost);
        const appliedCustom = Boolean(eff.hasCustomCost);

        // Actualizar en memoria local: en el historial como todos en modo pedido con el costo real pagado
        r.estado = "Pedido";
        setItemOrderNoticeSent(r, false);
        r.fechaPedidoProveedor = chosenDate;
        r.idPedidoProveedor = batchId;
        r.costo = finalUnitCost * qty;
        r.ganancia = finalUnitProfit * qty;
        r.esCostoCero = (finalUnitCost === 0);
        r.unitCostOriginal = eff.baseUnitCost;
        r.descuentoMartesAplicado = appliedTuesday;
        r.costoEspecialProveedor = appliedCustom;

        rowUpdates.push({
          saleId: r.saleId,
          code: r.code,
          size: r.size,
          changes: {
            estado: "Pedido",
            avisoPedidoEnviado: false,
            fechaPedidoProveedor: chosenDate,
            idPedidoProveedor: batchId,
            unitCost: finalUnitCost,
            unitProfit: finalUnitProfit,
            subtotalCosto: finalUnitCost * qty,
            subtotalGanancia: finalUnitProfit * qty,
            esCostoCero: finalUnitCost === 0,
            unitCostOriginal: eff.baseUnitCost,
            descuentoMartesAplicado: appliedTuesday,
            costoEspecialProveedor: appliedCustom
          }
        });
      });

      await updateMultipleSaleRows(rowUpdates);

      // Limpiar overrides temporales de los ítems ya finalizados
      rowsToFinalize.forEach(r => clearPendingCustomCost(r.saleId, r.code, r.size));

      // Solo guardar el descuento del proveedor si el lote incluye productos activos.
      if (activeRowsToFinalize.length > 0) {
        if (isTuesdayChecked) {
          tuesdayBatches.add(chosenDate);
        } else {
          tuesdayBatches.delete(chosenDate);
        }
        persistTuesdayBatches();
      }

      const m = document.getElementById("modalSupplierBatch");
      if (m) m.hidden = true;

      const activeFinalizedUnits = activeRowsToFinalize.reduce((sum, r) => sum + (Number(r.qty) || 1), 0);
      const cancelledFinalizedUnits = cancelledRows.reduce((sum, r) => sum + (Number(r.qty) || 1), 0);
      showToast(`¡Lote finalizado! (${activeFinalizedUnits} unidades al proveedor y ${cancelledFinalizedUnits} canceladas asociadas al lote del ${chosenDate}) ✓`);
      applyFilters();
      renderAnalyticsDashboard(allSaleRows);
    } catch (err) {
      alert("Error al finalizar el pedido al proveedor: " + err.message);
    } finally {
      btnConfirmBatch.disabled = false;
      btnConfirmBatch.innerHTML = `<i data-lucide="check" aria-hidden="true"></i> <span id="btnConfirmBatchText">Finalizar</span>`;
      ensureLucideIconsReady();
    }
  });
}

// Cerrar modal de lote
document.addEventListener("click", event => {
  if (event.target.closest('[data-action="close-batch-modal"]')) {
    const m = document.getElementById("modalSupplierBatch");
    if (m) m.hidden = true;
  }
});

// Botón para activar/desactivar la vista de faltantes por pagar
const btnToggleUnpaid = document.getElementById("btnToggleUnpaidView");
if (btnToggleUnpaid) {
  btnToggleUnpaid.addEventListener("click", () => {
    isUnpaidViewActive = !isUnpaidViewActive;
    btnToggleUnpaid.classList.toggle("is-active-filter", isUnpaidViewActive);
    applyFilters();
    showToast(isUnpaidViewActive ? "Mostrando solo pedidos entregados pendientes de pago" : "Mostrando todas las ventas");
  });
}

// ==========================================================================
// 7.15 GESTIÓN DE PAGOS, ABONOS Y CUOTAS INTERACTIVAS
// ==========================================================================
let currentPaymentSaleId = null;
let currentPaymentCode = null;
let currentPaymentRow = null;

const modalPayment = document.getElementById("modalPaymentManagement");
const payModalClient = document.getElementById("payModalClient");
const payModalFragrance = document.getElementById("payModalFragrance");
const payModalTotal = document.getElementById("payModalTotal");
const btnQuickFullPay = document.getElementById("btnQuickFullPay");
const btnQuickFullPayAmt = document.getElementById("btnQuickFullPayAmt");
const payInputAbono = document.getElementById("payInputAbono");
const btnPreset50 = document.getElementById("btnPreset50");
const txtPreset50 = document.getElementById("txtPreset50");
const payBalancePendingVal = document.getElementById("payBalancePendingVal");
const btnSaveAbono = document.getElementById("btnSaveAbono");
const btnResetUnpaid = document.getElementById("btnResetUnpaid");

function openPaymentModal(saleId, code, fusionKey = null) {
  let row = null;
  if (fusionKey && activeFusedRowsMap.has(fusionKey)) {
    row = activeFusedRowsMap.get(fusionKey);
  } else if (saleId && code && activeFusedRowsMap.has(`${saleId}__${code}`)) {
    row = activeFusedRowsMap.get(`${saleId}__${code}`);
  } else if (saleId && code) {
    const single = allSaleRows.find(r => r.saleId === saleId && r.code === code);
    if (single) {
      row = {
        ...single,
        isFused: false,
        items: [single],
        products: [{ ...single }]
      };
    }
  }

  if (!row || row.isReadOnly) return;

  currentPaymentSaleId = saleId;
  currentPaymentCode = code;
  currentPaymentRow = row;

  if (payModalClient) payModalClient.textContent = row.clientName;

  if (payModalFragrance) {
    if (row.products && row.products.length > 1) {
      payModalFragrance.innerHTML = row.products.map(p => `
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 4px; font-size: 0.82rem; padding: 2px 0; border-bottom: 1px dashed rgba(255,255,255,0.08);">
          <span>• ${escapeAttr(p.fragrance)} (${escapeAttr(p.size)})</span>
          <span style="font-weight: 700; color: var(--gold-primary);">${formatCLP(p.precioVenta)}</span>
        </div>
      `).join("");
    } else {
      payModalFragrance.textContent = `${row.fragrance} (${row.size})`;
    }
  }

  if (payModalTotal) payModalTotal.textContent = formatCLP(row.precioVenta);
  if (btnQuickFullPayAmt) btnQuickFullPayAmt.textContent = formatCLP(row.precioVenta);

  const half50 = Math.round(row.precioVenta / 2);
  if (txtPreset50) txtPreset50.textContent = formatCLP(half50);

  // Cargar abono existente o monto completo si ya está pagado
  if (payInputAbono) {
    if (row.montoPagado > 0 && !row.pagado) {
      payInputAbono.value = row.montoPagado;
    } else if (row.pagado) {
      payInputAbono.value = row.precioVenta;
    } else {
      payInputAbono.value = "";
    }
  }

  updateLivePaymentBalance();

  if (modalPayment) modalPayment.hidden = false;
  ensureLucideIconsReady();
}

function updateLivePaymentBalance() {
  if (!currentPaymentRow) return;
  if (!payInputAbono || !payBalancePendingVal) return;

  const entered = Number(payInputAbono.value) || 0;
  const total = currentPaymentRow.precioVenta || 0;
  const pending = Math.max(0, total - entered);

  if (entered >= total && total > 0) {
    payBalancePendingVal.style.color = "#16a34a";
    payBalancePendingVal.textContent = "0";
  } else {
    payBalancePendingVal.style.color = "#ef4444";
    payBalancePendingVal.textContent = formatCLP(pending);
  }
}

function closePaymentModal() {
  if (modalPayment) modalPayment.hidden = true;
  currentPaymentSaleId = null;
  currentPaymentCode = null;
  currentPaymentRow = null;
}

if (payInputAbono) {
  payInputAbono.addEventListener("input", updateLivePaymentBalance);
}

if (btnPreset50) {
  btnPreset50.addEventListener("click", () => {
    if (!currentPaymentRow) return;
    const half = Math.round(currentPaymentRow.precioVenta / 2);
    if (payInputAbono) {
      payInputAbono.value = half;
      updateLivePaymentBalance();
    }
  });
}

// Botones presets (+10k, +15k, +20k)
document.addEventListener("click", event => {
  const btn = event.target.closest("[data-preset]");
  if (!btn) return;
  const val = Number(btn.dataset.preset);
  if (val && payInputAbono) {
    const cur = Number(payInputAbono.value) || 0;
    payInputAbono.value = cur + val;
    updateLivePaymentBalance();
  }
});

// Cerrar modal de pago
document.addEventListener("click", event => {
  if (event.target.closest('[data-action="close-payment-modal"]')) {
    closePaymentModal();
  }
});

// 1. Marcar Pago Total (1 toque)
if (btnQuickFullPay) {
  btnQuickFullPay.addEventListener("click", async () => {
    if (!currentPaymentRow) return;
    const items = currentPaymentRow.items || [currentPaymentRow];
    const total = currentPaymentRow.precioVenta;

    currentPaymentRow.pagado = true;
    currentPaymentRow.montoPagado = total;
    currentPaymentRow.saldoPendiente = 0;

    const updates = [];
    items.forEach(it => {
      it.pagado = true;
      it.montoPagado = it.precioVenta;
      it.saldoPendiente = 0;

      const inAll = allSaleRows.find(r => r.saleId === it.saleId && r.code === it.code);
      if (inAll) {
        inAll.pagado = true;
        inAll.montoPagado = inAll.precioVenta;
        inAll.saldoPendiente = 0;
      }

      updates.push({
        saleId: it.saleId,
        code: it.code,
        changes: {
          pagado: true,
          montoPagado: it.precioVenta,
          saldoPendiente: 0
        }
      });
    });

    closePaymentModal();
    applyFilters();
    showToast(`¡Marcado como Pagado Total (${formatCLP(total)})! ✓`);

    try {
      await updateMultipleSaleRows(updates);
      localStorage.setItem("notes_sales_updated", Date.now().toString());
    } catch (err) {
      alert("Error al actualizar pago en Firestore: " + err.message);
    }
  });
}

// 2. Guardar Abono / Cuotas
if (btnSaveAbono) {
  btnSaveAbono.addEventListener("click", async () => {
    if (!currentPaymentRow) return;
    const items = currentPaymentRow.items || [currentPaymentRow];
    const total = currentPaymentRow.precioVenta;
    const entered = Number(payInputAbono ? payInputAbono.value : 0) || 0;

    if (entered <= 0) {
      alert("Por favor ingresa un monto de abono mayor a $0, o presiona 'Marcar como No Pagado'.");
      return;
    }

    const isFull = entered >= total;
    const pendingTotal = Math.max(0, total - entered);

    currentPaymentRow.pagado = isFull;
    currentPaymentRow.montoPagado = entered;
    currentPaymentRow.saldoPendiente = pendingTotal;

    // Distribuir el abono entre los ítems (FIFO)
    let remainingAbono = entered;
    const updates = [];

    items.forEach((it) => {
      const itPrice = it.precioVenta || 0;
      let itPaid = 0;

      if (isFull) {
        itPaid = itPrice;
      } else {
        if (remainingAbono >= itPrice) {
          itPaid = itPrice;
          remainingAbono -= itPrice;
        } else {
          itPaid = remainingAbono;
          remainingAbono = 0;
        }
      }

      const itPending = Math.max(0, itPrice - itPaid);
      const itIsPaid = (itPaid >= itPrice && itPrice > 0);

      it.pagado = itIsPaid;
      it.montoPagado = itPaid;
      it.saldoPendiente = itPending;

      const inAll = allSaleRows.find(r => r.saleId === it.saleId && r.code === it.code);
      if (inAll) {
        inAll.pagado = itIsPaid;
        inAll.montoPagado = itPaid;
        inAll.saldoPendiente = itPending;
      }

      updates.push({
        saleId: it.saleId,
        code: it.code,
        changes: {
          pagado: itIsPaid,
          montoPagado: itPaid,
          saldoPendiente: itPending
        }
      });
    });

    closePaymentModal();
    applyFilters();

    if (isFull) {
      showToast(`¡El abono completó el total! Marcado como Pagado (${formatCLP(entered)}) ✓`);
    } else {
      showToast(`Abono de ${formatCLP(entered)} registrado. Saldo pendiente: ${formatCLP(pendingTotal)} ✓`);
    }

    try {
      await updateMultipleSaleRows(updates);
      localStorage.setItem("notes_sales_updated", Date.now().toString());
    } catch (err) {
      alert("Error al guardar abono en Firestore: " + err.message);
    }
  });
}

// 3. Marcar como No Pagado ($0)
if (btnResetUnpaid) {
  btnResetUnpaid.addEventListener("click", async () => {
    if (!currentPaymentRow) return;
    const items = currentPaymentRow.items || [currentPaymentRow];
    const total = currentPaymentRow.precioVenta;

    currentPaymentRow.pagado = false;
    currentPaymentRow.montoPagado = 0;
    currentPaymentRow.saldoPendiente = total;

    const updates = [];
    items.forEach(it => {
      it.pagado = false;
      it.montoPagado = 0;
      it.saldoPendiente = it.precioVenta;

      const inAll = allSaleRows.find(r => r.saleId === it.saleId && r.code === it.code);
      if (inAll) {
        inAll.pagado = false;
        inAll.montoPagado = 0;
        inAll.saldoPendiente = inAll.precioVenta;
      }

      updates.push({
        saleId: it.saleId,
        code: it.code,
        changes: {
          pagado: false,
          montoPagado: 0,
          saldoPendiente: it.precioVenta
        }
      });
    });

    closePaymentModal();
    applyFilters();
    showToast("Marcado como No Pagado ($0 pagado)");

    try {
      await updateMultipleSaleRows(updates);
      localStorage.setItem("notes_sales_updated", Date.now().toString());
    } catch (err) {
      alert("Error al actualizar pago en Firestore: " + err.message);
    }
  });
}

// ==========================================================================
// 7.2 GESTIÓN DE GASTOS, BALANCES Y CONFIGURACIÓN (AJUSTES)
// ==========================================================================
const modalBalances = document.getElementById("modalBalances");
const btnOpenBalances = document.getElementById("btnOpenBalancesModal");
const btnOpenSettingsModal = document.getElementById("btnOpenSettingsModal");

function openSettingsModal() {
  if (!modalBalances) return;
  modalBalances.hidden = false;
  syncBalancesModalInputs();
  updateOctoberBalances();
  renderExpensesTable();
  ensureLucideIconsReady();
}

if (btnOpenBalances) btnOpenBalances.addEventListener("click", openSettingsModal);
if (btnOpenSettingsModal) btnOpenSettingsModal.addEventListener("click", openSettingsModal);

document.addEventListener("click", event => {
  if (event.target.closest('[data-action="close-balances-modal"]')) {
    if (modalBalances) modalBalances.hidden = true;
  } else if (event.target === modalBalances) {
    modalBalances.hidden = true;
  }
});

document.addEventListener("keydown", event => {
  if (event.key === "Escape" && modalBalances && !modalBalances.hidden) {
    modalBalances.hidden = true;
  }
});

// Abrir modal automáticamente si viene con parámetro de configuración en la URL
try {
  const urlParams = new URLSearchParams(window.location.search);
  if (urlParams.get("config") || urlParams.get("settings")) {
    setTimeout(openSettingsModal, 200);
  }
} catch (e) {}

// Pestañas internas de Gastos, Balances y Tamaño de Letra
document.addEventListener("click", event => {
  const tabBtn = event.target.closest(".btn-balance-tab");
  if (!tabBtn) return;
  const targetId = tabBtn.dataset.tab;
  document.querySelectorAll(".btn-balance-tab").forEach(b => b.classList.toggle("is-active", b === tabBtn));
  document.querySelectorAll(".balance-tab-content").forEach(content => {
    content.hidden = (content.id !== targetId);
  });
  ensureLucideIconsReady();
});

// ==========================================================================
// CONTROL DE TAMAÑO DE LETRA EN AJUSTES (LOCALSTORAGE)
// ==========================================================================
const FONT_SIZE_STORAGE_KEY = "notes_font_size";
const FONT_SCALE_STORAGE_KEY = "notes_font_scale";

function getScaleDescription(scale) {
  if (scale <= 92) return "Pequeño";
  if (scale <= 105) return "Normal (Predeterminado)";
  if (scale <= 120) return "Grande (+15%)";
  if (scale <= 135) return "Muy Grande (+30%)";
  return "Gigante (+45%)";
}

function applyAppFontSize(scale, showFeedback = false) {
  scale = Math.min(150, Math.max(85, Math.round(Number(scale) || 100)));
  const percentageStr = `${scale}%`;
  document.documentElement.style.fontSize = percentageStr;

  try {
    localStorage.setItem(FONT_SIZE_STORAGE_KEY, percentageStr);
    localStorage.setItem(FONT_SCALE_STORAGE_KEY, String(scale));
  } catch (e) {}

  const slider = document.getElementById("rangeFontSize");
  const numDisplay = document.getElementById("txtFontScalePercent");
  const descDisplay = document.getElementById("txtFontScaleName");
  const savedPill = document.getElementById("fontSavedIndicator");

  if (slider && Number(slider.value) !== scale) slider.value = scale;
  if (numDisplay) numDisplay.textContent = percentageStr;
  if (descDisplay) descDisplay.textContent = getScaleDescription(scale);

  document.querySelectorAll(".btn-font-preset").forEach(btn => {
    const btnScale = Number(btn.dataset.scale);
    btn.classList.toggle("is-active", btnScale === scale);
  });

  if (showFeedback && savedPill) {
    savedPill.hidden = false;
    savedPill.style.opacity = "1";
    clearTimeout(window.__fontSavedTimeout);
    window.__fontSavedTimeout = setTimeout(() => {
      savedPill.style.opacity = "0";
      setTimeout(() => { savedPill.hidden = true; }, 300);
    }, 2000);
  }
}

function initFontSizeControls() {
  let savedScale = 100;
  try {
    const raw = localStorage.getItem(FONT_SCALE_STORAGE_KEY);
    if (raw) savedScale = Number(raw) || 100;
  } catch (e) {}

  applyAppFontSize(savedScale, false);

  const slider = document.getElementById("rangeFontSize");
  if (slider) {
    slider.addEventListener("input", e => {
      applyAppFontSize(Number(e.target.value), false);
    });
    slider.addEventListener("change", e => {
      applyAppFontSize(Number(e.target.value), true);
    });
  }

  const btnInc = document.getElementById("btnFontInc");
  if (btnInc) {
    btnInc.addEventListener("click", () => {
      const cur = Number(localStorage.getItem(FONT_SCALE_STORAGE_KEY)) || 100;
      applyAppFontSize(cur + 5, true);
    });
  }

  const btnDec = document.getElementById("btnFontDec");
  if (btnDec) {
    btnDec.addEventListener("click", () => {
      const cur = Number(localStorage.getItem(FONT_SCALE_STORAGE_KEY)) || 100;
      applyAppFontSize(cur - 5, true);
    });
  }

  document.addEventListener("click", e => {
    const presetBtn = e.target.closest(".btn-font-preset");
    if (presetBtn && presetBtn.dataset.scale) {
      applyAppFontSize(Number(presetBtn.dataset.scale), true);
      return;
    }

    const resetBtn = e.target.closest("#btnResetFontSize");
    if (resetBtn) {
      applyAppFontSize(100, true);
      return;
    }
  });
}

function syncBalancesModalInputs() {
  const cfg = currentBalancesConfig || DEFAULT_BALANCES_CONFIG;
  const inputShipping = document.getElementById("cfgEnvioGratisMinimo");
  if (inputShipping) inputShipping.value = getNumericConfigValue(cfg.envioGratisMinimo, 120000);

  const inputCostoEnvio = document.getElementById("cfgCostoEnvioFijo");
  if (inputCostoEnvio) inputCostoEnvio.value = getNumericConfigValue(cfg.costoEnvioFijo, 6000);

  const bank = cfg.datosBancarios || DEFAULT_BALANCES_CONFIG.datosBancarios;
  const bankTitular = document.getElementById("bankTitular");
  const bankRut = document.getElementById("bankRut");
  const bankBanco = document.getElementById("bankBanco");
  const bankTipoCuenta = document.getElementById("bankTipoCuenta");
  const bankNumeroCuenta = document.getElementById("bankNumeroCuenta");
  const bankEmail = document.getElementById("bankEmail");

  if (bankTitular) bankTitular.value = bank.titular || "";
  if (bankRut) bankRut.value = bank.rut || "";
  if (bankBanco) bankBanco.value = bank.banco || "";
  if (bankTipoCuenta) bankTipoCuenta.value = bank.tipoCuenta || "";
  if (bankNumeroCuenta) bankNumeroCuenta.value = bank.numeroCuenta || "";
  if (bankEmail) bankEmail.value = bank.email || "";

  const expenseDateInput = document.getElementById("expenseDate");
  if (expenseDateInput && !expenseDateInput.value) {
    expenseDateInput.value = new Date().toISOString().split("T")[0];
  }
}

function updateOctoberBalances() {
  const octRows = allSaleRows.filter(r => (r.fecha || "").startsWith("2026-10"));
  const octVentas = octRows.reduce((sum, r) => sum + r.precioVenta, 0);
  const octCostos = octRows.reduce((sum, r) => sum + r.costo, 0);

  // Capital de 150.000 generado en octubre que se resta del total y se agrega a gastos
  const capitalOctubre = Number(currentBalancesConfig?.capitalOctubre) || 150000;

  const otherOctExpenses = currentExpenses
    .filter(g => (g.fecha || "").startsWith("2026-10"))
    .reduce((sum, g) => sum + (Number(g.monto) || 0), 0);

  const totalGastosOctubre = capitalOctubre + otherOctExpenses;
  const gananciaNetaOctubre = (octVentas - octCostos) - totalGastosOctubre;

  const elVentas = document.getElementById("balanceOctVentas");
  const elCosto = document.getElementById("balanceOctCosto");
  const elGastos = document.getElementById("balanceOctGastos");
  const elGanancia = document.getElementById("balanceOctGananciaNeta");

  if (elVentas) elVentas.textContent = formatCLP(octVentas);
  if (elCosto) elCosto.textContent = formatCLP(octCostos);
  if (elGastos) elGastos.textContent = formatCLP(totalGastosOctubre);
  if (elGanancia) {
    elGanancia.textContent = formatCLP(gananciaNetaOctubre);
    elGanancia.style.color = gananciaNetaOctubre >= 0 ? "#16a34a" : "#dc2626";
  }
}

function renderExpensesTable() {
  const tbody = document.getElementById("expensesTableBody");
  if (!tbody) return;

  if (currentExpenses.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--text-muted); padding:12px;">No hay gastos adicionales registrados</td></tr>`;
    return;
  }

  tbody.innerHTML = currentExpenses.map(g => `
    <tr>
      <td>${g.fecha || "-"}</td>
      <td><span class="code-chip">${g.categoria || "Gasto"}</span></td>
      <td>${g.descripcion || "-"}</td>
      <td style="text-align: right; font-family: var(--font-mono); font-weight: 700; color: #dc2626;">-${formatCLP(g.monto)}</td>
      <td style="text-align: center;">
        <button type="button" class="btn-edit-row" data-action="delete-expense" data-expense-id="${g.id}" title="Eliminar gasto" style="color: #ef4444;">
          <i data-lucide="trash-2" style="width: 14px; height: 14px;"></i>
        </button>
      </td>
    </tr>
  `).join("");
}

// Guardar configuración de envío gratis y flete
const formShippingConfig = document.getElementById("formShippingConfig");
if (formShippingConfig) {
  formShippingConfig.addEventListener("submit", async e => {
    e.preventDefault();
    const val = getNumericConfigValue(document.getElementById("cfgEnvioGratisMinimo")?.value, 120000);
    const costoEnvioFijo = getNumericConfigValue(document.getElementById("cfgCostoEnvioFijo")?.value, 6000);
    try {
      await saveBalancesConfig({
        envioGratisMinimo: val,
        costoEnvioFijo
      });
      currentBalancesConfig.envioGratisMinimo = val;
      currentBalancesConfig.costoEnvioFijo = costoEnvioFijo;
      showToast("Ajustes de envío guardados en Firestore ✓");
      applyFilters();
    } catch (err) {
      alert("Error al guardar ajustes de envío y descuento: " + err.message);
    }
  });
}

// Guardar datos bancarios
const formBankConfig = document.getElementById("formBankConfig");
if (formBankConfig) {
  formBankConfig.addEventListener("submit", async e => {
    e.preventDefault();
    const titular = document.getElementById("bankTitular").value.trim();
    const rut = document.getElementById("bankRut").value.trim();
    const banco = document.getElementById("bankBanco").value.trim();
    const tipoCuenta = document.getElementById("bankTipoCuenta").value.trim();
    const numeroCuenta = document.getElementById("bankNumeroCuenta").value.trim();
    const email = document.getElementById("bankEmail").value.trim();

    const datosBancarios = { titular, rut, banco, tipoCuenta, numeroCuenta, email };
    try {
      await saveBalancesConfig({ datosBancarios });
      currentBalancesConfig.datosBancarios = datosBancarios;
      showToast("Datos de cuenta bancaria guardados ✓");
      applyFilters();
    } catch (err) {
      alert("Error al guardar datos de cuenta: " + err.message);
    }
  });
}

// Agregar nuevo gasto
const formNewExpense = document.getElementById("formNewExpense");
if (formNewExpense) {
  formNewExpense.addEventListener("submit", async e => {
    e.preventDefault();
    const fecha = document.getElementById("expenseDate").value;
    const categoria = document.getElementById("expenseCategory").value;
    const descripcion = document.getElementById("expenseDescription").value.trim();
    const monto = Number(document.getElementById("expenseAmount").value) || 0;

    if (!fecha || !descripcion || monto <= 0) {
      alert("Por favor completa los campos del gasto correctamente.");
      return;
    }

    try {
      const res = await saveGasto({ fecha, categoria, descripcion, monto });
      currentExpenses.unshift({ id: res.id, fecha, categoria, descripcion, monto });
      document.getElementById("expenseDescription").value = "";
      document.getElementById("expenseAmount").value = "";
      renderExpensesTable();
      updateOctoberBalances();
      showToast("Gasto registrado exitosamente ✓");
      ensureLucideIconsReady();
    } catch (err) {
      alert("Error al registrar gasto: " + err.message);
    }
  });
}

// Eliminar gasto
document.addEventListener("click", async event => {
  const btn = event.target.closest('[data-action="delete-expense"]');
  if (!btn) return;
  const expenseId = btn.dataset.expenseId;
  if (!confirm("¿Seguro que deseas eliminar este gasto registrado?")) return;

  try {
    await deleteGasto(expenseId);
    currentExpenses = currentExpenses.filter(g => g.id !== expenseId);
    renderExpensesTable();
    updateOctoberBalances();
    showToast("Gasto eliminado ✓");
    ensureLucideIconsReady();
  } catch (err) {
    alert("Error al eliminar gasto: " + err.message);
  }
});

// Botón de colapsar / desplegar un lote cerrado
document.addEventListener("click", event => {
  const btn = event.target.closest('[data-action="toggle-batch-collapse"]');
  if (!btn) return;

  const batchKey = btn.dataset.batchKey;
  if (!batchKey) return;

  if (collapsedSupplierBatches.has(batchKey)) {
    collapsedSupplierBatches.delete(batchKey);
  } else {
    collapsedSupplierBatches.add(batchKey);
  }
  persistCollapsedBatches();

  const isNowCollapsed = collapsedSupplierBatches.has(batchKey);
  const rows = document.querySelectorAll(`tr[data-batch-row="${batchKey}"]`);
  rows.forEach(r => r.classList.toggle("batch-collapsed-row", isNowCollapsed));

  btn.innerHTML = `
    <i data-lucide="${isNowCollapsed ? 'chevron-right' : 'chevron-down'}" style="width: 14px; height: 14px;"></i>
    <span>${isNowCollapsed ? 'Desplegar' : 'Contraer'}</span>
  `;
  ensureLucideIconsReady();
});

// Mostrar detalle de flete y envío gratis al hacer clic/tap en la insignia móvil
document.addEventListener("click", event => {
  const badge = event.target.closest('[data-action="show-shipping-info"]');
  if (!badge) return;
  const msg = badge.dataset.shippingInfo;
  if (msg) showToast(msg);
});

// 8. Exportar a CSV compatible con Excel
function exportToCSV() {
  const query = (searchInput.value || "").trim();
  const filtered = (query || isUnpaidViewActive) ? currentFilteredRows : allSaleRows;

  if (filtered.length === 0) {
    alert("No hay filas para exportar.");
    return;
  }

  const headers = ["Fecha", "Código", "Fragancia", "Formato", "Cantidad", "Cliente", "Teléfono", "Institución", "Precio Venta", "Costo", "Ganancia", "Estado", "Pagado"];
  const csvRows = [headers.join(";")];

  filtered.forEach(r => {
    const rowData = [
      `"${r.fecha}"`,
      `"${r.code}"`,
      `"${r.fragrance.replace(/"/g, '""')}"`,
      `"${r.size}"`,
      r.qty,
      `"${r.clientName.replace(/"/g, '""')}"`,
      `"${r.clientPhone}"`,
      `"${r.institution.replace(/"/g, '""')}"`,
      r.precioVenta,
      r.costo,
      r.ganancia,
      `"${r.estado}"`,
      r.pagado ? "PAGADO" : (r.montoPagado > 0 ? `"ABONO ($${r.montoPagado.toLocaleString("es-CL")}, Debe $${r.saldoPendiente.toLocaleString("es-CL")})"` : "PENDIENTE")
    ];
    csvRows.push(rowData.join(";"));
  });

  const csvContent = "\uFEFF" + csvRows.join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Ventas_Notes_Sillage_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// 9. Lógica de Precios, Costos y Cálculos Dinámicos (leyendo tarifas desde config/catalogo)
function calculateItemPricing(code, size, product, overridePrice = null, overrideCost = null) {
  const normCode = (code || "").toUpperCase().trim();
  const hyphenCode = normCode.replace(/^([A-Z]+)-?(\d+)$/, "$1-$2");
  const cleanSize = (size || "").toLowerCase().replace(/\s+/g, "");
  const cfg = getCatalogPricingConfig();
  const { standardPrices, linePrices, specialPrices } = cfg;

  const explicitSpecial =
    (typeof specialPrices[normCode] === "number" ? specialPrices[normCode] : null) ??
    (typeof specialPrices[hyphenCode] === "number" ? specialPrices[hyphenCode] : null) ??
    (normCode.startsWith("SPLASH") && typeof specialPrices.SPLASH === "number" ? specialPrices.SPLASH : null);

  let defaultPrice = standardPrices["100ml"] ?? 17000;

  if (explicitSpecial !== null) {
    defaultPrice = explicitSpecial;
  } else if (product) {
    if (product.tiered) {
      defaultPrice = standardPrices[cleanSize] ?? standardPrices["100ml"] ?? 17000;
    } else if (normCode.startsWith("Q")) {
      defaultPrice = linePrices.Q?.[cleanSize] ?? (cleanSize === "100ml" ? (product.price || linePrices.Q?.["100ml"] || 26000) : 26000);
    } else if (normCode.startsWith("J")) {
      defaultPrice = linePrices.J?.[cleanSize] ?? product.price ?? linePrices.J?.default ?? 8000;
    } else if (/^S-?\d+/.test(normCode)) {
      defaultPrice = linePrices.S?.[cleanSize] ?? product.price ?? linePrices.S?.default ?? 6000;
    } else if (/^Z-?\d+/.test(normCode)) {
      defaultPrice = linePrices.Z?.default ?? product.price ?? 3900;
    } else {
      defaultPrice = product.price ?? standardPrices["100ml"] ?? 17000;
    }
  } else {
    // Estimación por código desde config/catalogo si es producto histórico
    if (normCode.startsWith("Q")) {
      defaultPrice = linePrices.Q?.[cleanSize] ?? linePrices.Q?.["100ml"] ?? 26000;
    } else if (normCode.startsWith("J")) {
      defaultPrice = linePrices.J?.[cleanSize] ?? linePrices.J?.default ?? 8000;
    } else if (/^S-?\d+/.test(normCode)) {
      defaultPrice = linePrices.S?.[cleanSize] ?? linePrices.S?.default ?? 6000;
    } else if (/^Z-?\d+/.test(normCode)) {
      defaultPrice = linePrices.Z?.default ?? 3900;
    } else {
      defaultPrice = standardPrices[cleanSize] ?? standardPrices["100ml"] ?? 17000;
    }
  }

  // Costo base unitario del producto según catálogo o financials
  let defaultCost = Math.round(defaultPrice * 0.5);
  if (typeof getUnitFinancials === "function") {
    const fin = getUnitFinancials(normCode, cleanSize, defaultPrice);
    if (fin) {
      defaultCost = fin.unitCost;
    }
  }

  const hasOverridePrice = overridePrice !== null && overridePrice !== "" && !isNaN(Number(overridePrice));
  const unitPrice = hasOverridePrice ? Math.max(0, Number(overridePrice)) : defaultPrice;

  const hasOverrideCost = overrideCost !== null && overrideCost !== "" && !isNaN(Number(overrideCost));
  const unitCost = hasOverrideCost ? Math.max(0, Number(overrideCost)) : defaultCost;

  // Ganancia real: precio de venta menos costo del producto (si costo es 0, todo es ganancia)
  const unitProfit = Math.max(0, unitPrice - unitCost);

  return { unitPrice, unitCost, unitProfit, defaultPrice, defaultCost };
}

function updateModalFinancialPreview(forceResetPrice = false) {
  const prodVal = manualProductSelect.value;
  const p = catalogProducts.find(x => x.id === prodVal || x.code === prodVal);
  const size = manualSizeSelect.value || "100 ml";
  const qty = Math.max(1, parseInt(manualQty.value, 10) || 1);
  const code = p ? p.code : (prodVal || "");

  // Precios y costos base sin override
  const basePricing = calculateItemPricing(code, size, p);
  const keepZeroCost = Boolean(btnSetZeroCost && btnSetZeroCost.classList.contains("active"));
  const keepClientGift = Boolean(btnSetClientGift && btnSetClientGift.classList.contains("active"));
  const keepAtCost = Boolean(btnSetAtCost && btnSetAtCost.classList.contains("active"));

  // Manejo de valores forzados o restablecidos
  if (forceResetPrice) {
    if (keepZeroCost) {
      if (manualUnitCost) manualUnitCost.value = 0;
    } else {
      if (manualUnitCost) manualUnitCost.value = basePricing.defaultCost;
    }

    if (keepClientGift) {
      if (manualUnitPrice) manualUnitPrice.value = 0;
    } else if (keepAtCost) {
      const currentCost = (manualUnitCost && manualUnitCost.value !== "") ? Number(manualUnitCost.value) : basePricing.defaultCost;
      if (manualUnitPrice) manualUnitPrice.value = currentCost;
    } else {
      if (manualUnitPrice) manualUnitPrice.value = basePricing.defaultPrice;
    }
  } else {
    // Si los inputs están vacíos, rellenar con valores base según corresponda
    if (manualUnitCost && manualUnitCost.value === "") {
      manualUnitCost.value = keepZeroCost ? 0 : basePricing.defaultCost;
    }
    if (manualUnitPrice && manualUnitPrice.value === "") {
      if (keepClientGift) {
        manualUnitPrice.value = 0;
      } else if (keepAtCost) {
        manualUnitPrice.value = manualUnitCost ? manualUnitCost.value : basePricing.defaultCost;
      } else {
        manualUnitPrice.value = basePricing.defaultPrice;
      }
    }
  }

  const rawUserPrice = manualUnitPrice ? manualUnitPrice.value.trim() : "";
  const overridePriceVal = rawUserPrice !== "" ? parseFloat(rawUserPrice) : null;

  const rawUserCost = manualUnitCost ? manualUnitCost.value.trim() : "";
  const overrideCostVal = rawUserCost !== "" ? parseFloat(rawUserCost) : null;

  const pricing = calculateItemPricing(code, size, p, overridePriceVal, overrideCostVal);

  const subtotalVenta = pricing.unitPrice * qty;
  const subtotalCosto = pricing.unitCost * qty;
  const subtotalGanancia = pricing.unitProfit * qty;

  if (modalMode === "edit" && currentModalEditItems && currentModalEditItems.length > 1) {
    let grandTotalVenta = 0;
    let grandTotalCosto = 0;
    let grandTotalGanancia = 0;
    let grandTotalUnits = 0;

    currentModalEditItems.forEach((it, idx) => {
      if (idx === currentModalActiveItemIdx) {
        grandTotalVenta += subtotalVenta;
        grandTotalCosto += subtotalCosto;
        grandTotalGanancia += subtotalGanancia;
        grandTotalUnits += qty;
      } else {
        const iq = Number(it.qty) || 1;
        const iPrice = typeof it.precioVenta === "number" ? it.precioVenta : ((Number(it.unitPrice) || 0) * iq);
        const iCost = typeof it.costo === "number" ? it.costo : ((Number(it.unitCost) || 0) * iq);
        const iProfit = typeof it.ganancia === "number" ? it.ganancia : (iPrice - iCost);
        grandTotalVenta += iPrice;
        grandTotalCosto += iCost;
        grandTotalGanancia += iProfit;
        grandTotalUnits += iq;
      }
    });

    if (calcUnitPrice) calcUnitPrice.textContent = formatCLP(pricing.unitPrice);
    if (calcTotalPrice) calcTotalPrice.textContent = `${formatCLP(grandTotalVenta)} (${grandTotalUnits} un.)`;
    if (calcTotalCost) calcTotalCost.textContent = formatCLP(grandTotalCosto);

    if (calcTotalProfit) {
      if (grandTotalGanancia > 0) {
        calcTotalProfit.textContent = `+${formatCLP(grandTotalGanancia)}`;
        calcTotalProfit.classList.remove("profit-zero");
      } else {
        calcTotalProfit.textContent = formatCLP(grandTotalGanancia);
        calcTotalProfit.classList.add("profit-zero");
      }
    }
  } else {
    if (calcUnitPrice) calcUnitPrice.textContent = formatCLP(pricing.unitPrice);
    if (calcTotalPrice) calcTotalPrice.textContent = formatCLP(subtotalVenta);
    if (calcTotalCost) calcTotalCost.textContent = formatCLP(subtotalCosto);

    if (calcTotalProfit) {
      if (subtotalGanancia > 0) {
        calcTotalProfit.textContent = `+${formatCLP(subtotalGanancia)}`;
        calcTotalProfit.classList.remove("profit-zero");
      } else {
        calcTotalProfit.textContent = formatCLP(0);
        calcTotalProfit.classList.add("profit-zero");
      }
    }
  }

  // Sincronizar botones de acceso rápido y visualización
  const isZeroCost = pricing.unitCost === 0;
  const isClientGift = pricing.unitPrice === 0;
  const isAtCost = (pricing.unitProfit === 0 && !isZeroCost && !isClientGift);

  if (btnSetZeroCost) btnSetZeroCost.classList.toggle("active", isZeroCost);
  if (btnSetClientGift) btnSetClientGift.classList.toggle("active", isClientGift);
  if (btnSetAtCost) btnSetAtCost.classList.toggle("active", isAtCost);
}

function populateSizeSelectForProduct(p, currentSelectedSize) {
  manualSizeSelect.innerHTML = "";
  let sizes = [];

  const normCode = (p?.code || "").toUpperCase().trim();
  const { standardPrices, linePrices } = getCatalogPricingConfig();

  if (p?.tiered) {
    sizes = [
      { size: "100 ml", label: `100 ml (${formatCLP(standardPrices["100ml"] ?? 17000)})` },
      { size: "50 ml", label: `50 ml (${formatCLP(standardPrices["50ml"] ?? 11000)})` },
      { size: "20 ml", label: `20 ml (${formatCLP(standardPrices["20ml"] ?? 6500)})` }
    ];
  } else if (normCode.startsWith("Q")) {
    sizes = [
      { size: "100 ml", label: `100 ml (${formatCLP(linePrices.Q?.["100ml"] ?? 26000)})` },
      { size: "50 ml", label: `50 ml (${formatCLP(linePrices.Q?.["50ml"] ?? 17000)})` },
      { size: "20 ml", label: `20 ml (${formatCLP(linePrices.Q?.["20ml"] ?? 9500)})` }
    ];
  } else if (normCode.startsWith("J")) {
    sizes = [
      { size: "50 ml", label: `50 ml (${formatCLP(linePrices.J?.["50ml"] ?? 8000)})` },
      { size: "20 ml", label: `20 ml (${formatCLP(linePrices.J?.["20ml"] ?? 5000)})` }
    ];
  } else if (/^S-?\d+/.test(normCode)) {
    sizes = [
      { size: "400 ml", label: `400 ml (${formatCLP(linePrices.S?.["400ml"] ?? 6000)})` },
      { size: "500 ml", label: `500 ml (${formatCLP(linePrices.S?.["500ml"] ?? 7000)})` }
    ];
  } else if (p?.fixedSize) {
    const fixedPrice = calculateItemPricing(normCode, p.fixedSize, p).defaultPrice;
    sizes = [
      { size: p.fixedSize, label: `${p.fixedSize} (${formatCLP(fixedPrice)})` }
    ];
  } else {
    sizes = [
      { size: "100 ml", label: `100 ml (${formatCLP(standardPrices["100ml"] ?? 17000)})` },
      { size: "50 ml", label: `50 ml (${formatCLP(standardPrices["50ml"] ?? 11000)})` },
      { size: "20 ml", label: `20 ml (${formatCLP(standardPrices["20ml"] ?? 6500)})` }
    ];
  }

  if (currentSelectedSize && !sizes.some(s => s.size.toLowerCase() === currentSelectedSize.toLowerCase())) {
    sizes.unshift({ size: currentSelectedSize, label: currentSelectedSize });
  }

  sizes.forEach(s => {
    const opt = document.createElement("option");
    opt.value = s.size;
    opt.textContent = s.label;
    if (currentSelectedSize && s.size.toLowerCase() === currentSelectedSize.toLowerCase()) {
      opt.selected = true;
    }
    manualSizeSelect.appendChild(opt);
  });
}

function toInputDateFormat(dateStr, isoStr) {
  if (isoStr && typeof isoStr === "string" && isoStr.length >= 10 && !isNaN(new Date(isoStr).getTime())) {
    return isoStr.slice(0, 10);
  }
  if (dateStr && typeof dateStr === "string" && dateStr.includes("-")) {
    const parts = dateStr.split("-");
    if (parts.length === 3) {
      if (parts[0].length === 4) return `${parts[0]}-${parts[1].padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
      if (parts[2].length === 4) return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
    }
  }
  return new Date().toISOString().slice(0, 10);
}

// 10. Abrir Modal en Modo "Nueva Venta"
let currentModalEditItems = [];
let currentModalActiveItemIdx = 0;

function syncActiveItemFromForm() {
  if (!currentModalEditItems || !currentModalEditItems[currentModalActiveItemIdx]) return;
  const it = currentModalEditItems[currentModalActiveItemIdx];
  const prodVal = manualProductSelect.value;
  let p = catalogProducts.find(x => x.id === prodVal || x.code === prodVal);
  if (p) {
    it.code = p.code;
    it.fragrance = p.name;
  } else {
    const opt = manualProductSelect.options[manualProductSelect.selectedIndex];
    it.fragrance = opt ? opt.text.replace(/^\[.*?\]\s*/, "") : (it.fragrance || "Perfume");
    it.code = prodVal || it.code || "S/C";
  }

  it.size = manualSizeSelect.value || "100 ml";
  it.qty = parseInt(manualQty.value, 10) || 1;
  const selectedStatus = manualStatus.value || "Entregado";
  it.estado = getStatusSlug(it.estado) === "encarrito" && selectedStatus === "Pendiente"
    ? it.estado
    : selectedStatus;
  if (typeof it.pagado !== "boolean") it.pagado = true;
  if (manualConfirmed) it.confirmado = manualConfirmed.checked;

  const rawUserPrice = manualUnitPrice ? manualUnitPrice.value.trim() : "";
  const overridePrice = rawUserPrice !== "" ? parseFloat(rawUserPrice) : null;
  const rawUserCost = manualUnitCost ? manualUnitCost.value.trim() : "";
  const overrideCost = rawUserCost !== "" ? parseFloat(rawUserCost) : null;

  const fin = calculateItemPricing(it.code, it.size, p, overridePrice, overrideCost);
  it.unitPrice = fin.unitPrice;
  it.unitCost = fin.unitCost;
  it.unitProfit = fin.unitProfit;
  it.precioVenta = fin.unitPrice * it.qty;
  it.costo = fin.unitCost * it.qty;
  it.ganancia = fin.unitProfit * it.qty;
  it.esCostoCero = (fin.unitCost === 0);
  it.esRegaloCliente = (fin.unitPrice === 0);
  it.esAlCosto = (fin.unitProfit === 0 && fin.unitPrice > 0 && fin.unitPrice === fin.unitCost);
}

function loadModalItemToForm(item) {
  if (!item) return;
  modalSaleCodeBadge.textContent = item.code || "-";

  let matchedProduct = catalogProducts.find(x => x.code === item.code || x.id === item.code);
  if (!matchedProduct) {
    matchedProduct = catalogProducts.find(x => normalizeProductCode(x.code) === normalizeProductCode(item.code));
  }
  if (!matchedProduct) {
    matchedProduct = catalogProducts.find(x => x.name.toLowerCase() === (item.fragrance || "").toLowerCase());
  }
  if (!matchedProduct) {
    const sug = findSearchSuggestion(item.fragrance, catalogProducts);
    if (sug) {
      matchedProduct = catalogProducts.find(x => x.name.toLowerCase() === sug.toLowerCase() || productMatchesQuery(x, sug, catalogProducts));
    }
  }

  if (manualProductSearch) {
    manualProductSearch.value = matchedProduct ? matchedProduct.name : (item.fragrance || "");
  }
  if (manualProductMatchBadge) manualProductMatchBadge.hidden = true;

  if (matchedProduct) {
    manualProductSelect.value = matchedProduct.id;
    populateSizeSelectForProduct(matchedProduct, item.size);
  } else {
    let customOpt = manualProductSelect.querySelector(`option[value="${item.code}"]`);
    if (!customOpt) {
      customOpt = document.createElement("option");
      customOpt.value = item.code;
      customOpt.textContent = `[${item.code}] ${item.fragrance} (Histórico)`;
      manualProductSelect.appendChild(customOpt);
    }
    manualProductSelect.value = item.code;
    populateSizeSelectForProduct(null, item.size);
  }

  manualQty.value = item.qty || 1;
  manualStatus.value = getStatusSlug(item.estado) === "encarrito"
    ? "Pendiente"
    : (item.estado || "Entregado");
  if (manualConfirmed) manualConfirmed.checked = Boolean(item.confirmado);

  const unitPriceFromItem = (item.qty > 0) ? Math.round((item.precioVenta || 0) / item.qty) : (item.unitPrice || 0);
  const unitCostFromItem = (item.qty > 0) ? Math.round((item.costo || 0) / item.qty) : (item.unitCost || 0);

  if (manualUnitPrice) manualUnitPrice.value = unitPriceFromItem;
  if (manualUnitCost) manualUnitCost.value = unitCostFromItem;
  if (btnSetZeroCost) btnSetZeroCost.classList.toggle("active", unitCostFromItem === 0);
  if (btnSetClientGift) btnSetClientGift.classList.toggle("active", unitPriceFromItem === 0);
  if (btnSetAtCost) btnSetAtCost.classList.toggle("active", item.ganancia === 0 && unitPriceFromItem > 0 && unitPriceFromItem === unitCostFromItem);

  updateModalFinancialPreview(false);
  renderMultiProductsChips();
}

function renderMultiProductsChips() {
  const container = document.getElementById("modalMultiProductsContainer");
  const listEl = document.getElementById("multiProductsList");
  const countTitle = document.getElementById("multiProductsCountTitle");
  const activeLabel = document.getElementById("activeItemEditingLabel");

  if (!container || !listEl || !currentModalEditItems) return;

  const count = currentModalEditItems.length;
  if (count <= 1) {
    container.hidden = true;
    return;
  }

  container.hidden = false;
  if (countTitle) countTitle.textContent = `Perfumes de este pedido (${count}):`;

  const activeItem = currentModalEditItems[currentModalActiveItemIdx] || currentModalEditItems[0];
  if (activeLabel && activeItem) {
    activeLabel.textContent = `Editando perfume ${currentModalActiveItemIdx + 1} de ${count}: [${activeItem.code || "-"}] ${activeItem.fragrance || "Sin nombre"}`;
  }

  listEl.innerHTML = currentModalEditItems.map((it, idx) => {
    const isActive = idx === currentModalActiveItemIdx;
    const statusSlug = getVisibleStatusSlug(it.estado);
    const priceStr = formatCLP(it.precioVenta || ((it.unitPrice || 0) * (it.qty || 1)) || 0);

    return `
      <button type="button" class="btn-product-tab ${isActive ? 'is-active' : ''}" data-item-idx="${idx}">
        <div class="tab-left">
          <span class="tab-index">#${idx + 1}</span>
          <span class="tab-code">${escapeAttr(it.code || "-")}</span>
          <span class="tab-name" title="${escapeAttr(it.fragrance || "")}">${escapeAttr(it.fragrance || "Perfume")}</span>
        </div>
        <div class="tab-right">
          <span class="tab-size">${escapeAttr(it.size || "100 ml")}</span>
          <span class="tab-qty">x${it.qty || 1}</span>
          <span class="tab-price">${priceStr}</span>
          <span class="status-dot dot-${statusSlug}" title="${escapeAttr(statusSlug === "pendiente" && getStatusSlug(it.estado) === "encarrito" ? "Pendiente" : (it.estado || ""))}"></span>
          ${isActive ? '<span class="tab-badge-active">Editando</span>' : ''}
        </div>
      </button>
    `;
  }).join("");
}

function openNewSaleModal() {
  modalMode = "new";
  currentEditSaleId = null;
  currentEditCode = null;
  currentModalEditItems = [];
  currentModalActiveItemIdx = 0;
  newOrderItems = [];
  renderNewOrderItems();

  const multiContainer = document.getElementById("modalMultiProductsContainer");
  if (multiContainer) multiContainer.hidden = true;

  modalSaleTitle.textContent = "Crear pedido de cliente";
  modalSaleCodeBadge.hidden = true;
  btnDeleteInModal.hidden = true;
  btnSubmitModal.textContent = "Guardar pedido";
  if (newOrderProductsPanel) newOrderProductsPanel.hidden = false;
  if (btnAddProductToOrder) btnAddProductToOrder.hidden = false;

  manualDate.value = new Date().toISOString().slice(0, 10);
  manualCustomerName.value = "";
  manualCustomerPhone.value = "";
  manualInstitution.value = "";
  lastAutoFilledPhone = "";
  lastAutoFilledInst = "";

  const matchBadge = document.getElementById("customerMatchBadge");
  if (matchBadge) matchBadge.hidden = true;

  if (manualProductSelect.options.length > 1) {
    manualProductSelect.selectedIndex = 1;
    const p = catalogProducts.find(x => x.id === manualProductSelect.value);
    populateSizeSelectForProduct(p, "100 ml");
  }

  manualQty.value = "1";
  manualStatus.value = "Pendiente";
  if (manualConfirmed) manualConfirmed.checked = true;
  if (btnSetAtCost) btnSetAtCost.classList.remove("active");
  if (btnSetZeroCost) btnSetZeroCost.classList.remove("active");
  if (btnSetClientGift) btnSetClientGift.classList.remove("active");
  if (manualUnitPrice) manualUnitPrice.value = "";
  if (manualUnitCost) manualUnitCost.value = "";
  if (manualProductSearch) manualProductSearch.value = "";
  if (manualProductMatchBadge) manualProductMatchBadge.hidden = true;

  updateModalFinancialPreview(true);
  modalNewSale.hidden = false;
  ensureLucideIconsReady();
}

// 11. Abrir Modal en Modo "Editar Venta"
function openEditSaleModal(saleId, code, fusionKey) {
  modalMode = "edit";
  currentEditSaleId = saleId;
  currentEditCode = code;

  // 1. Obtener la fila o grupo
  const targetRow = (fusionKey && activeFusedRowsMap.has(fusionKey))
    ? activeFusedRowsMap.get(fusionKey)
    : allSaleRows.find(r => r.saleId === saleId && r.code === code);

  if (!targetRow) {
    alert("No se encontró el registro seleccionado en la tabla.");
    return;
  }
  if (targetRow.isReadOnly) {
    showToast("Este ítem al costo está sincronizado desde Pedidos");
    return;
  }

  // 2. Extraer todos los perfumes del pedido / cliente
  let items = [];
  if (targetRow.isFused && Array.isArray(targetRow.items) && targetRow.items.length > 0) {
    items = targetRow.items.map(it => ({ ...it }));
  } else if (saleId) {
    const siblings = allSaleRows.filter(r => r.saleId === saleId);
    if (siblings.length > 0) {
      items = siblings.map(it => ({ ...it }));
    }
  }

  if (items.length === 0) {
    items = [{ ...targetRow }];
  }

  currentModalEditItems = items;

  // Seleccionar el índice que coincide con el código clicado
  const matchedIdx = items.findIndex(it => it.code === code);
  currentModalActiveItemIdx = matchedIdx >= 0 ? matchedIdx : 0;

  // 3. Encabezados y títulos del Modal
  const isMulti = items.length > 1;
  modalSaleTitle.textContent = isMulti ? `Editar Venta (${items.length} perfumes)` : "Editar Venta";
  modalSaleCodeBadge.textContent = items[currentModalActiveItemIdx].code || "-";
  modalSaleCodeBadge.hidden = false;
  btnDeleteInModal.hidden = false;
  btnSubmitModal.textContent = "Guardar Cambios";
  if (newOrderProductsPanel) newOrderProductsPanel.hidden = true;
  if (btnAddProductToOrder) btnAddProductToOrder.hidden = true;

  // 4. Datos generales del cliente (comunes a todos sus perfumes)
  manualDate.value = toInputDateFormat(targetRow.fecha, targetRow.fechaISO);
  manualCustomerName.value = targetRow.clientName || "";
  manualCustomerPhone.value = targetRow.clientPhone || "";
  manualInstitution.value = targetRow.institution || "";
  lastAutoFilledPhone = "";
  lastAutoFilledInst = "";

  handleCustomerNameAutoRecognition();

  // 5. Mostrar o esconder el gestor de múltiples perfumes
  const multiContainer = document.getElementById("modalMultiProductsContainer");
  if (multiContainer) {
    multiContainer.hidden = !isMulti;
    if (isMulti) {
      renderMultiProductsChips();
    }
  }

  // 6. Cargar el ítem activo en los controles del formulario
  loadModalItemToForm(items[currentModalActiveItemIdx]);

  modalNewSale.hidden = false;
  ensureLucideIconsReady();
}

if (btnNewManualSale) {
  btnNewManualSale.addEventListener("click", openNewSaleModal);
}

function renderNewOrderItems() {
  if (!newOrderProductsPanel || !newOrderProductsList) return;
  newOrderProductsPanel.hidden = newOrderItems.length === 0;
  newOrderProductsList.innerHTML = newOrderItems.map((item, index) => `
    <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 0.8rem;">
      <span>${escapeHTML(item.name)} (${escapeHTML(item.size)}) x${item.qty}</span>
      <button type="button" class="btn-subtle-link" data-action="remove-new-order-item" data-index="${index}" aria-label="Quitar ${escapeAttr(item.name)} del pedido">Quitar</button>
    </div>
  `).join("");
}

if (btnAddProductToOrder) {
  btnAddProductToOrder.addEventListener("click", () => {
    const productValue = manualProductSelect.value;
    const product = catalogProducts.find(item => item.id === productValue || item.code === productValue);
    if (!product) {
      showToast("Selecciona un perfume del catálogo");
      return;
    }

    const size = manualSizeSelect.value || "100 ml";
    const unitPriceInput = manualUnitPrice?.value.trim() || "";
    const unitCostInput = manualUnitCost?.value.trim() || "";
    const pricing = calculateItemPricing(
      product.code,
      size,
      product,
      unitPriceInput ? Number(unitPriceInput) : null,
      unitCostInput ? Number(unitCostInput) : null
    );

    newOrderItems.push({
      code: product.code,
      name: product.name,
      size,
      qty: parseInt(manualQty.value, 10) || 1,
      unitPrice: pricing.unitPrice,
      unitCost: pricing.unitCost,
      unitProfit: pricing.unitProfit,
      estado: manualStatus.value,
      pagado: false,
      confirmado: Boolean(manualConfirmed?.checked)
    });
    renderNewOrderItems();
    showToast(`${product.name} agregado al pedido`);
  });
}

if (newOrderProductsList) {
  newOrderProductsList.addEventListener("click", event => {
    const removeButton = event.target.closest('[data-action="remove-new-order-item"]');
    if (!removeButton) return;
    const index = Number(removeButton.dataset.index);
    if (!Number.isInteger(index) || index < 0 || index >= newOrderItems.length) return;
    newOrderItems.splice(index, 1);
    renderNewOrderItems();
  });
}

const multiProductsList = document.getElementById("multiProductsList");
if (multiProductsList) {
  multiProductsList.addEventListener("click", e => {
    const btnTab = e.target.closest('[data-item-idx]');
    if (!btnTab) return;
    const targetIdx = parseInt(btnTab.dataset.itemIdx, 10);
    if (isNaN(targetIdx) || targetIdx === currentModalActiveItemIdx) return;

    syncActiveItemFromForm();
    currentModalActiveItemIdx = targetIdx;
    loadModalItemToForm(currentModalEditItems[targetIdx]);
  });
}

manualProductSelect.addEventListener("change", () => {
  const prodVal = manualProductSelect.value;
  const p = catalogProducts.find(x => x.id === prodVal || x.code === prodVal);
  if (manualProductSearch && p) {
    manualProductSearch.value = p.name;
    if (manualProductMatchBadge) manualProductMatchBadge.hidden = true;
  }
  populateSizeSelectForProduct(p, manualSizeSelect.value);
  updateModalFinancialPreview(true);
});

// Autocompletado inteligente de perfume en el modal con tolerancia a errores tipográficos (catalogo.html)
if (manualProductSearch) {
  manualProductSearch.addEventListener("input", () => {
    const term = manualProductSearch.value.trim();
    if (!term) {
      if (manualProductMatchBadge) manualProductMatchBadge.hidden = true;
      return;
    }

    const allProds = getAllAvailableProducts();

    // 1. Coincidencia directa por código o productMatchesQuery
    let matched = allProds.find(p => productMatchesQuery(p, term, allProds));
    let isTypo = false;

    // 2. Si no encuentra directo, buscar por sugerencia (editDistance / Levenshtein de catalogo.html)
    if (!matched) {
      const sug = findSearchSuggestion(term, allProds);
      if (sug) {
        matched = allProds.find(p => (p.name || "").toLowerCase() === sug.toLowerCase() || productMatchesQuery(p, sug, allProds));
        isTypo = Boolean(matched);
      }
    }

    // 3. Búsqueda por similitud de caracteres (distancia de edición en nombre compacto)
    if (!matched && term.length >= 3) {
      const normTerm = normalizeSearchText(term).replace(/\s+/g, "");
      let bestDistance = Math.max(2, Math.floor(normTerm.length / 3)) + 1;
      allProds.forEach(p => {
        const pNorm = normalizeSearchText(p.name || "").replace(/\s+/g, "");
        const d = editDistance(normTerm, pNorm);
        if (d < bestDistance) {
          bestDistance = d;
          matched = p;
          isTypo = true;
        }
      });
    }

    if (matched) {
      let opt = Array.from(manualProductSelect.options).find(o => o.value === matched.id || o.value === matched.code);
      if (!opt) {
        opt = document.createElement("option");
        opt.value = matched.code;
        opt.textContent = `[${matched.code}] ${matched.name}`;
        manualProductSelect.appendChild(opt);
      }
      manualProductSelect.value = opt.value;
      populateSizeSelectForProduct(matched, manualSizeSelect.value);
      updateModalFinancialPreview(true);

      if (manualProductMatchBadge) {
        manualProductMatchBadge.textContent = isTypo
          ? `✓ Sugerido: [${matched.code}] ${matched.name}`
          : `✓ Seleccionado: [${matched.code}] ${matched.name}`;
        manualProductMatchBadge.style.color = isTypo ? "#9333ea" : "#16a34a";
        manualProductMatchBadge.hidden = false;
      }
    } else {
      if (manualProductMatchBadge) {
        manualProductMatchBadge.textContent = "Sin coincidencia en catálogo";
        manualProductMatchBadge.style.color = "#dc2626";
        manualProductMatchBadge.hidden = false;
      }
    }
  });
}

manualSizeSelect.addEventListener("change", () => updateModalFinancialPreview(true));
manualQty.addEventListener("input", () => updateModalFinancialPreview(false));
manualQty.addEventListener("change", () => updateModalFinancialPreview(false));

if (manualUnitPrice) {
  manualUnitPrice.addEventListener("input", () => {
    const val = Number(manualUnitPrice.value);
    if (btnSetAtCost && btnSetAtCost.classList.contains("active")) {
      const currentCost = manualUnitCost ? Number(manualUnitCost.value) : null;
      if (currentCost !== null && val !== currentCost) {
        btnSetAtCost.classList.remove("active");
      }
    }
    updateModalFinancialPreview(false);
  });
}

if (manualUnitCost) {
  manualUnitCost.addEventListener("input", () => {
    const val = Number(manualUnitCost.value);
    if (btnSetAtCost && btnSetAtCost.classList.contains("active")) {
      if (manualUnitPrice) manualUnitPrice.value = val;
    }
    updateModalFinancialPreview(false);
  });
}

if (btnSetZeroCost) {
  btnSetZeroCost.addEventListener("click", () => {
    const isCurrentlyZero = (manualUnitCost && Number(manualUnitCost.value) === 0 && manualUnitCost.value !== "");
    if (isCurrentlyZero) {
      const prodVal = manualProductSelect.value;
      const p = catalogProducts.find(x => x.id === prodVal || x.code === prodVal);
      const size = manualSizeSelect.value || "100 ml";
      const code = p ? p.code : (prodVal || "");
      const base = calculateItemPricing(code, size, p);
      if (manualUnitCost) manualUnitCost.value = base.defaultCost;
    } else {
      if (manualUnitCost) manualUnitCost.value = 0;
    }
    updateModalFinancialPreview(false);
  });
}

if (btnSetClientGift) {
  btnSetClientGift.addEventListener("click", () => {
    const isCurrentlyGift = (manualUnitPrice && Number(manualUnitPrice.value) === 0 && manualUnitPrice.value !== "");
    if (isCurrentlyGift) {
      const prodVal = manualProductSelect.value;
      const p = catalogProducts.find(x => x.id === prodVal || x.code === prodVal);
      const size = manualSizeSelect.value || "100 ml";
      const code = p ? p.code : (prodVal || "");
      const base = calculateItemPricing(code, size, p);
      if (manualUnitPrice) manualUnitPrice.value = base.defaultPrice;
    } else {
      if (manualUnitPrice) manualUnitPrice.value = 0;
      if (btnSetAtCost) btnSetAtCost.classList.remove("active");
    }
    updateModalFinancialPreview(false);
  });
}

if (btnSetAtCost) {
  btnSetAtCost.addEventListener("click", () => {
    const isCurrentlyAtCost = btnSetAtCost.classList.contains("active");
    if (isCurrentlyAtCost) {
      btnSetAtCost.classList.remove("active");
      const prodVal = manualProductSelect.value;
      const p = catalogProducts.find(x => x.id === prodVal || x.code === prodVal);
      const size = manualSizeSelect.value || "100 ml";
      const code = p ? p.code : (prodVal || "");
      const base = calculateItemPricing(code, size, p);
      if (manualUnitPrice) manualUnitPrice.value = base.defaultPrice;
    } else {
      btnSetAtCost.classList.add("active");
      if (btnSetClientGift) btnSetClientGift.classList.remove("active");
      const prodVal = manualProductSelect.value;
      const p = catalogProducts.find(x => x.id === prodVal || x.code === prodVal);
      const size = manualSizeSelect.value || "100 ml";
      const code = p ? p.code : (prodVal || "");
      const base = calculateItemPricing(code, size, p);
      const currentCost = (manualUnitCost && manualUnitCost.value !== "") ? manualUnitCost.value : base.defaultCost;
      if (manualUnitPrice) manualUnitPrice.value = currentCost;
    }
    updateModalFinancialPreview(false);
  });
}

if (btnResetCost) {
  btnResetCost.addEventListener("click", () => {
    if (btnSetZeroCost) btnSetZeroCost.classList.remove("active");
    if (btnSetClientGift) btnSetClientGift.classList.remove("active");
    if (btnSetAtCost) btnSetAtCost.classList.remove("active");
    updateModalFinancialPreview(true);
  });
}

// Guardar (Crear o Editar)
newSaleForm.addEventListener("submit", async e => {
  e.preventDefault();

  const prodVal = manualProductSelect.value;
  let p = catalogProducts.find(x => x.id === prodVal || x.code === prodVal);

  const dateVal = manualDate.value || new Date().toISOString().slice(0, 10);
  const customerName = document.getElementById("manualCustomerName").value.trim();
  const customerPhone = document.getElementById("manualCustomerPhone").value.trim();
  const institution = document.getElementById("manualInstitution").value.trim();
  const size = manualSizeSelect.value;
  const qty = parseInt(document.getElementById("manualQty").value, 10) || 1;
  const estado = document.getElementById("manualStatus").value;
  const existingPaid = modalMode === "edit"
    ? currentModalEditItems?.[currentModalActiveItemIdx]?.pagado
    : false;
  const pagado = typeof existingPaid === "boolean" ? existingPaid : true;
  const confirmado = document.getElementById("manualConfirmed")?.checked || true;

  if (!customerName) {
    alert("Por favor ingresa el nombre del cliente.");
    return;
  }

  if (!p) {
    const opt = manualProductSelect.options[manualProductSelect.selectedIndex];
    const nameMatch = opt ? opt.text.replace(/^\[.*?\]\s*/, "") : "Perfume";
    p = {
      code: prodVal || "S/C",
      name: nameMatch,
      price: 17000,
      tiered: true
    };
  }

  const rawUserPrice = manualUnitPrice ? manualUnitPrice.value.trim() : "";
  const overridePriceVal = rawUserPrice !== "" ? parseFloat(rawUserPrice) : null;
  const rawUserCost = manualUnitCost ? manualUnitCost.value.trim() : "";
  const overrideCostVal = rawUserCost !== "" ? parseFloat(rawUserCost) : null;
  const { unitPrice, unitCost, unitProfit } = calculateItemPricing(p.code, size, p, overridePriceVal, overrideCostVal);

  if (modalMode === "edit" && currentEditSaleId) {
    try {
      btnSubmitModal.disabled = true;
      btnSubmitModal.textContent = "Guardando cambios...";

      if (currentModalEditItems && currentModalEditItems.length > 1) {
        syncActiveItemFromForm();

        // Agrupar por saleId para guardar
        const salesMap = new Map();
        currentModalEditItems.forEach(it => {
          const sId = it.saleId || currentEditSaleId;
          if (!salesMap.has(sId)) salesMap.set(sId, []);
          salesMap.get(sId).push(it);
        });

        for (const [sId, sItems] of salesMap.entries()) {
          await updateSaleWithMultipleItems(sId, { dateVal, customerName, customerPhone, institution }, sItems);
        }
      } else {
        await updateFullSaleRow(currentEditSaleId, currentEditCode, {
          dateVal,
          customerName,
          customerPhone,
          institution,
          product: p,
          size,
          qty,
          unitPrice,
          unitCost,
          unitProfit,
          estado,
          pagado,
          confirmado
        });
      }

      // Sincronizar y actualizar retroactivamente pedidos anteriores si faltaba teléfono o institución
      let backfillCount = 0;
      if (customerPhone || institution) {
        try {
          const syncRes = await syncCustomerInfoToPastSales(customerName, customerPhone, institution);
          backfillCount = syncRes?.updatedCount || 0;
        } catch (errSync) {
          console.warn("Aviso actualizando pedidos anteriores del cliente:", errSync);
        }
      }

      modalNewSale.hidden = true;
      if (backfillCount > 0) {
        showToast(`Venta actualizada (y sincronizados ${backfillCount} pedidos anteriores de ${customerName}) ✓`);
      } else {
        showToast("Venta actualizada con éxito ✓");
      }
      await loadSales();
    } catch (err) {
      alert("Error al actualizar la venta: " + err.message);
    } finally {
      btnSubmitModal.disabled = false;
      btnSubmitModal.textContent = "Guardar Cambios";
    }
  } else {
    // Modo Nueva Venta
    const itemsToSave = newOrderItems.length > 0 ? newOrderItems : [{
      code: p.code,
      name: p.name,
      size,
      qty,
      unitPrice,
      unitCost,
      unitProfit,
      estado,
      pagado,
      confirmado
    }];
    const salePayload = {
      customerName,
      customerPhone,
      institution,
      origin: institution ? `Venta Directa (${institution})` : "Venta Directa",
      notes: institution ? `Institución: ${institution}` : "",
      estado,
      pagado: itemsToSave.every(item => item.pagado),
      confirmado,
      items: itemsToSave
    };

    try {
      btnSubmitModal.disabled = true;
      btnSubmitModal.textContent = "Guardando...";

      await recordSale(salePayload);

      // Sincronizar y actualizar retroactivamente pedidos anteriores si faltaba teléfono o institución
      let backfillCount = 0;
      if (customerPhone || institution) {
        try {
          const syncRes = await syncCustomerInfoToPastSales(customerName, customerPhone, institution);
          backfillCount = syncRes?.updatedCount || 0;
        } catch (errSync) {
          console.warn("Aviso actualizando pedidos anteriores del cliente:", errSync);
        }
      }

      modalNewSale.hidden = true;
      newOrderItems = [];
      newSaleForm.reset();
      if (backfillCount > 0) {
        showToast(`Pedido registrado (y sincronizados ${backfillCount} pedidos anteriores de ${customerName}) ✓`);
      } else {
        showToast("Pedido registrado con éxito ✓");
      }
      await loadSales();
    } catch (err) {
      alert("Error al registrar la venta en Firestore: " + err.message);
    } finally {
      btnSubmitModal.disabled = false;
      btnSubmitModal.textContent = "Guardar pedido";
    }
  }
});

// Event listeners para reconocimiento en tiempo real del cliente
manualCustomerName.addEventListener("input", handleCustomerNameAutoRecognition);
manualCustomerName.addEventListener("change", handleCustomerNameAutoRecognition);

// Eliminar venta desde el basurero dentro del Modal
btnDeleteInModal.addEventListener("click", async () => {
  if (!currentEditSaleId) return;

  if (currentModalEditItems && currentModalEditItems.length > 1) {
    const activeItem = currentModalEditItems[currentModalActiveItemIdx];
    const itemDesc = `[${activeItem.code || "-"}] ${activeItem.fragrance || "Perfume"}`;
    if (!confirm(`¿Deseas eliminar SOLO el perfume seleccionado (${itemDesc}) de este pedido?`)) return;

    try {
      btnDeleteInModal.disabled = true;
      btnDeleteInModal.textContent = "Eliminando...";

      await deleteSaleRow(activeItem.saleId || currentEditSaleId, activeItem.code);
      showToast(`Perfume ${itemDesc} eliminado del pedido ✓`);

      currentModalEditItems.splice(currentModalActiveItemIdx, 1);
      currentModalActiveItemIdx = Math.max(0, currentModalActiveItemIdx - 1);

      if (currentModalEditItems.length <= 1) {
        const multiContainer = document.getElementById("modalMultiProductsContainer");
        if (multiContainer) multiContainer.hidden = true;
      }

      loadModalItemToForm(currentModalEditItems[currentModalActiveItemIdx]);
      renderMultiProductsChips();
      await loadSales();
    } catch (err) {
      alert("Error al eliminar perfume: " + err.message);
    } finally {
      btnDeleteInModal.disabled = false;
      btnDeleteInModal.innerHTML = `<i data-lucide="trash-2" aria-hidden="true"></i><span>Eliminar Venta</span>`;
      ensureLucideIconsReady();
    }
    return;
  }

  const row = allSaleRows.find(r => r.saleId === currentEditSaleId && r.code === currentEditCode);
  const desc = row ? `[${row.code}] ${row.fragrance} para ${row.clientName}` : "esta venta";

  if (!confirm(`¿Eliminar permanentemente de Firestore ${desc}? Esta acción no se puede deshacer.`)) return;

  try {
    btnDeleteInModal.disabled = true;
    btnDeleteInModal.textContent = "Eliminando...";

    await deleteSaleRow(currentEditSaleId, currentEditCode);
    modalNewSale.hidden = true;
    showToast("Venta eliminada de Firestore ✓");
    await loadSales();
  } catch (err) {
    alert("Error al eliminar venta: " + err.message);
  } finally {
    btnDeleteInModal.disabled = false;
    btnDeleteInModal.innerHTML = `<i data-lucide="trash-2" aria-hidden="true"></i><span>Eliminar Venta</span>`;
    ensureLucideIconsReady();
  }
});

// Abrir edición o gestión de pago al hacer clic en los controles de la fila
tableBody.addEventListener("click", async e => {
  const removeHistoricalAdjustmentBtn = e.target.closest('[data-action="remove-historical-adjustment"]');
  if (removeHistoricalAdjustmentBtn) {
    const saleId = removeHistoricalAdjustmentBtn.dataset.saleId;
    const targetRow = allSaleRows.find(row =>
      row.saleId === saleId && row.canRemoveFromSalesSheet
    );
    if (!targetRow) {
      showToast("No se encontró el ajuste histórico que quieres quitar");
      return;
    }

    const confirmed = confirm(
      `¿Quitar ${targetRow.code} ${targetRow.fragrance} de la planilla de Ventas? El pedido oficial del proveedor no se modificará.`
    );
    if (!confirmed) return;

    try {
      const removedAdjustments = getRemovedHistoricalAdjustments();
      removedAdjustments.add(saleId);
      persistRemovedHistoricalAdjustments(removedAdjustments);
      allSaleRows = allSaleRows.filter(row => row.saleId !== saleId);
      applyFilters();
      showToast(`${targetRow.code} quitado de la planilla de Ventas`);
    } catch (error) {
      console.error("No se pudo quitar el ajuste histórico de la planilla:", error);
      alert(`No se pudo quitar el producto: ${error.message}`);
    }
    return;
  }

  const btnOrdered = e.target.closest('[data-action="send-wa-ordered"]');
  if (btnOrdered) {
    const isCurrentlyGreen = btnOrdered.classList.contains("phone-order-green");
    const saleId = btnOrdered.dataset.saleId;
    const code = btnOrdered.dataset.code;
    const fusionKey = btnOrdered.dataset.fusionKey;
    const phone = btnOrdered.dataset.phone;
    const targetRow = (fusionKey && activeFusedRowsMap.has(fusionKey))
      ? activeFusedRowsMap.get(fusionKey)
      : allSaleRows.find(item => item.saleId === saleId && item.code === code);
    const orderedOrders = targetRow ? getCustomerOrderedOrders(targetRow) : [];
    if (orderedOrders.length === 0 && targetRow) orderedOrders.push(targetRow);

    if (isCurrentlyGreen && (e.altKey || e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      const resetUpdates = [];
      orderedOrders.forEach(item => {
        setItemOrderNoticeSent(item, false);
        if (item.saleId && item.code) {
          resetUpdates.push({
            saleId: item.saleId,
            code: item.code,
            changes: { avisoPedidoEnviado: false }
          });
        }
      });

      const orderedButtons = tableBody.querySelectorAll('[data-action="send-wa-ordered"]');
      orderedButtons.forEach(btn => {
        const sameOrder = orderedOrders.some(item =>
          item.saleId === btn.dataset.saleId && item.code === btn.dataset.code
        );
        if (sameOrder || (phone && btn.dataset.phone === phone)) {
          btn.classList.remove("phone-order-green");
          btn.classList.add("phone-order-orange");
          btn.title = `Enviar aviso por WhatsApp: pedido solicitado al proveedor (${btn.querySelector("span")?.textContent || ""})`;
          const oldIcon = btn.querySelector("svg, i");
          if (oldIcon) {
            const newIcon = document.createElement("i");
            newIcon.setAttribute("data-lucide", "message-circle");
            newIcon.setAttribute("aria-hidden", "true");
            oldIcon.replaceWith(newIcon);
          }
        }
      });
      ensureLucideIconsReady();
      showToast("Aviso de pedido desmarcado (vuelve a naranjo) ✓");
      if (resetUpdates.length > 0) {
        updateMultipleSaleRows(resetUpdates).catch(error => {
          console.error("No se pudo restablecer el aviso de pedido en Firestore:", error);
          showToast(`No se pudo guardar el cambio: ${error.message}`);
        });
      }
      return;
    }

    btnOrdered.classList.remove("phone-order-orange");
    btnOrdered.classList.add("phone-order-green");
    btnOrdered.title = "Aviso de pedido ya enviado ✓ (Click para volver a abrir WhatsApp)";
    const oldIcon = btnOrdered.querySelector("svg, i");
    if (oldIcon) {
      const newIcon = document.createElement("i");
      newIcon.setAttribute("data-lucide", "check-check");
      newIcon.setAttribute("aria-hidden", "true");
      oldIcon.replaceWith(newIcon);
    }

    const updates = [];
    orderedOrders.forEach(item => {
      setItemOrderNoticeSent(item, true);
      if (item.saleId && item.code) {
        updates.push({
          saleId: item.saleId,
          code: item.code,
          changes: { avisoPedidoEnviado: true }
        });
      }
    });

    const orderedButtons = tableBody.querySelectorAll('[data-action="send-wa-ordered"]');
    orderedButtons.forEach(btn => {
      const sameOrder = orderedOrders.some(item =>
        item.saleId === btn.dataset.saleId && item.code === btn.dataset.code
      );
      if (sameOrder || (phone && btn.dataset.phone === phone)) {
        btn.classList.remove("phone-order-orange");
        btn.classList.add("phone-order-green");
        btn.title = "Aviso de pedido ya enviado ✓ (Click para volver a abrir WhatsApp)";
        const icon = btn.querySelector("svg, i");
        if (icon) {
          const newIcon = document.createElement("i");
          newIcon.setAttribute("data-lucide", "check-check");
          newIcon.setAttribute("aria-hidden", "true");
          icon.replaceWith(newIcon);
        }
      }
    });
    ensureLucideIconsReady();
    showToast("¡Aviso de pedido por WhatsApp registrado como enviado! ✓");
    if (updates.length > 0) {
      updateMultipleSaleRows(updates).catch(error => {
        console.error("No se pudo guardar avisoPedidoEnviado en Firestore:", error);
        showToast(`No se pudo registrar el aviso: ${error.message}`);
      });
    }
    return;
  }

  const btnReceived = e.target.closest('[data-action="send-wa-received"]');
  if (btnReceived) {
    const isCurrentlyGreen = btnReceived.classList.contains("phone-received-green");

    // Si el usuario hace Alt+Click o Shift+Click sobre el botón verde para deshacer (volver a naranjo):
    if (isCurrentlyGreen && (e.altKey || e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();

      const saleId = btnReceived.dataset.saleId;
      const code = btnReceived.dataset.code;
      const fusionKey = btnReceived.dataset.fusionKey;
      const phone = btnReceived.dataset.phone;

      const targetRow = (fusionKey && activeFusedRowsMap.has(fusionKey))
        ? activeFusedRowsMap.get(fusionKey)
        : allSaleRows.find(r => r.saleId === saleId && r.code === code);

      const itemsToReset = targetRow ? getCustomerReceivedOrders(targetRow) : [];
      if (itemsToReset.length === 0 && targetRow) itemsToReset.push(targetRow);

      const resetUpdates = [];
      itemsToReset.forEach(it => {
        setItemReceivedNoticeSent(it, false);
        if (it.saleId && it.code) {
          resetUpdates.push({
            saleId: it.saleId,
            code: it.code,
            changes: { avisoRecepcionEnviado: false }
          });
        }
      });

      // Actualizar visualmente a naranjo
      const allReceivedBtns = tableBody.querySelectorAll('[data-action="send-wa-received"]');
      allReceivedBtns.forEach(btn => {
        const bSaleId = btn.dataset.saleId;
        const bCode = btn.dataset.code;
        const bPhone = btn.dataset.phone;
        if (itemsToReset.some(it => it.saleId === bSaleId && it.code === bCode) || (phone && bPhone === phone)) {
          btn.classList.remove("phone-received-green");
          btn.classList.add("phone-received-orange");
          btn.title = `Enviar aviso por WhatsApp: pedido recepcionado (${btn.querySelector("span")?.textContent || ""})`;
          const oldIcon = btn.querySelector("svg, i");
          if (oldIcon) {
            const newI = document.createElement("i");
            newI.setAttribute("data-lucide", "message-circle");
            newI.setAttribute("aria-hidden", "true");
            oldIcon.replaceWith(newI);
          }
        }
      });
      ensureLucideIconsReady();

      showToast("Aviso por WhatsApp desmarcado (vuelve a naranjo) ✓");
      if (resetUpdates.length > 0) {
        updateMultipleSaleRows(resetUpdates).catch(console.warn);
      }
      return;
    }

    // Flujo normal: El usuario hace clic para enviar el WhatsApp
    // No llamamos e.preventDefault() para que el navegador abra el enlace waUrl nativamente en una pestaña nueva
    btnReceived.classList.remove("phone-received-orange");
    btnReceived.classList.add("phone-received-green");
    btnReceived.title = "Aviso de recepción ya enviado ✓ (Click para volver a abrir WhatsApp)";
    const oldIcon = btnReceived.querySelector("svg, i");
    if (oldIcon) {
      const newI = document.createElement("i");
      newI.setAttribute("data-lucide", "check-check");
      newI.setAttribute("aria-hidden", "true");
      oldIcon.replaceWith(newI);
    }

    const saleId = btnReceived.dataset.saleId;
    const code = btnReceived.dataset.code;
    const fusionKey = btnReceived.dataset.fusionKey;
    const phone = btnReceived.dataset.phone;

    const targetRow = (fusionKey && activeFusedRowsMap.has(fusionKey))
      ? activeFusedRowsMap.get(fusionKey)
      : allSaleRows.find(r => r.saleId === saleId && r.code === code);

    const receivedOrders = targetRow ? getCustomerReceivedOrders(targetRow) : [];
    if (receivedOrders.length === 0 && targetRow) receivedOrders.push(targetRow);

    const updates = [];
    receivedOrders.forEach(item => {
      setItemReceivedNoticeSent(item, true);
      if (item.saleId && item.code) {
        updates.push({
          saleId: item.saleId,
          code: item.code,
          changes: { avisoRecepcionEnviado: true }
        });
      }
    });

    // Actualizar visualmente cualquier otra fila del mismo cliente en la tabla
    const allReceivedBtns = tableBody.querySelectorAll('[data-action="send-wa-received"]');
    allReceivedBtns.forEach(btn => {
      const bSaleId = btn.dataset.saleId;
      const bCode = btn.dataset.code;
      const bPhone = btn.dataset.phone;
      if (receivedOrders.some(it => it.saleId === bSaleId && it.code === bCode) || (phone && bPhone === phone)) {
        btn.classList.remove("phone-received-orange");
        btn.classList.add("phone-received-green");
        btn.title = "Aviso de recepción ya enviado ✓ (Click para volver a abrir WhatsApp)";
        const bIcon = btn.querySelector("svg, i");
        if (bIcon) {
          const newI = document.createElement("i");
          newI.setAttribute("data-lucide", "check-check");
          newI.setAttribute("aria-hidden", "true");
          bIcon.replaceWith(newI);
        }
      }
    });
    ensureLucideIconsReady();

    showToast("¡Aviso por WhatsApp registrado como enviado! ✓");

    if (updates.length > 0) {
      updateMultipleSaleRows(updates).catch(err => {
        console.warn("No se pudo actualizar avisoRecepcionEnviado en Firestore:", err);
      });
    }
  }

  const btnEdit = e.target.closest('[data-action="edit-row"]');
  if (btnEdit) {
    const saleId = btnEdit.dataset.saleId;
    const code = btnEdit.dataset.code;
    const fusionKey = btnEdit.dataset.fusionKey;
    openEditSaleModal(saleId, code, fusionKey);
    return;
  }

  const btnPay = e.target.closest('[data-action="open-payment-modal"]');
  if (btnPay) {
    const saleId = btnPay.dataset.saleId;
    const code = btnPay.dataset.code;
    const fusionKey = btnPay.dataset.fusionKey;
    openPaymentModal(saleId, code, fusionKey);
    return;
  }

  const btnMarkPaid = e.target.closest('[data-action="mark-paid-direct"]');
  if (btnMarkPaid) {
    const saleId = btnMarkPaid.dataset.saleId;
    const code = btnMarkPaid.dataset.code;
    const fusionKey = btnMarkPaid.dataset.fusionKey;

    if (fusionKey && activeFusedRowsMap.has(fusionKey)) {
      const fused = activeFusedRowsMap.get(fusionKey);
      const items = fused.items || [];
      const updates = [];
      items.forEach(it => {
        it.pagado = true;
        it.montoPagado = it.precioVenta;
        it.saldoPendiente = 0;
        const inAll = allSaleRows.find(r => r.saleId === it.saleId && r.code === it.code);
        if (inAll) {
          inAll.pagado = true;
          inAll.montoPagado = inAll.precioVenta;
          inAll.saldoPendiente = 0;
        }
        updates.push({
          saleId: it.saleId,
          code: it.code,
          changes: { pagado: true, montoPagado: it.precioVenta, saldoPendiente: 0 }
        });
      });
      fused.pagado = true;
      fused.montoPagado = fused.precioVenta;
      fused.saldoPendiente = 0;
      applyFilters();
      showToast("¡Venta marcada como Pagada! Retirada de faltantes ✓");
      try {
        await updateMultipleSaleRows(updates);
        localStorage.setItem("notes_sales_updated", Date.now().toString());
      } catch (err) {
        alert("Error al actualizar pago en Firestore: " + err.message);
      }
      return;
    }

    allSaleRows.forEach(r => {
      if (r.saleId === saleId && r.code === code) {
        r.pagado = true;
        r.montoPagado = r.precioVenta;
        r.saldoPendiente = 0;
      }
    });
    applyFilters();
    showToast("¡Venta marcada como Pagada! Retirada de faltantes ✓");
    try {
      await updateSaleRow(saleId, code, { pagado: true, montoPagado: allSaleRows.find(r => r.saleId === saleId && r.code === code)?.precioVenta || 0, saldoPendiente: 0 });
      localStorage.setItem("notes_sales_updated", Date.now().toString());
    } catch (err) {
      alert("Error al actualizar pago en Firestore: " + err.message);
    }
    return;
  }
});

// Event listeners de controles de búsqueda y sincronización
searchInput.addEventListener("input", applyFilters);
btnClearSearch.addEventListener("click", () => {
  searchInput.value = "";
  applyFilters();
});
if (btnExportCSV) btnExportCSV.addEventListener("click", exportToCSV);

// Aplicar sugerencia de búsqueda inteligente al hacer clic en "¿Quisiste decir...?"
document.addEventListener("click", event => {
  const btn = event.target.closest('[data-action="apply-suggestion"]');
  if (!btn) return;
  const suggestion = btn.dataset.suggestion;
  if (!suggestion) return;
  searchInput.value = suggestion;
  applyFilters();
  searchInput.focus();
});

// Cerrar modal al hacer clic en fondo o botones
document.addEventListener("click", e => {
  if (e.target.closest('[data-action="close-modal"]')) {
    modalNewSale.hidden = true;
  } else if (e.target === modalNewSale) {
    modalNewSale.hidden = true;
  }
});

document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !modalNewSale.hidden) {
    modalNewSale.hidden = true;
  }
});

// ==========================================================================
// CONTROL DE AUTENTICACIÓN Y PROTECCIÓN DE ACCESO (FIREBASE AUTH)
// ==========================================================================
const ventasAuthModalOverlay = document.getElementById("ventasAuthModalOverlay");
const authVentasUserBar = document.getElementById("authVentasUserBar");
const authVentasEmailText = document.getElementById("authVentasEmailText");
const btnVentasLogout = document.getElementById("btnVentasLogout");
const ventasAuthForm = document.getElementById("ventasAuthForm");
const ventasAuthEmail = document.getElementById("ventasAuthEmail");
const ventasAuthPassword = document.getElementById("ventasAuthPassword");
const btnToggleVentasAuthPassword = document.getElementById("btnToggleVentasAuthPassword");
const ventasEyeOpen = document.getElementById("ventasEyeOpen");
const ventasEyeClosed = document.getElementById("ventasEyeClosed");
const ventasAuthErrorAlert = document.getElementById("ventasAuthErrorAlert");
const ventasAuthErrorMsg = document.getElementById("ventasAuthErrorMsg");
const btnSubmitVentasAuth = document.getElementById("btnSubmitVentasAuth");
const ventasAuthSpinner = document.getElementById("ventasAuthSpinner");
const ventasAuthBtnText = document.getElementById("ventasAuthBtnText");

let isVentasAuthenticated = false;

function showVentasAuthError(msg) {
  if (ventasAuthErrorMsg) ventasAuthErrorMsg.textContent = msg;
  if (ventasAuthErrorAlert) ventasAuthErrorAlert.hidden = false;
  ensureLucideIconsReady();
}

function clearVentasAuthError() {
  if (ventasAuthErrorAlert) ventasAuthErrorAlert.hidden = true;
  if (ventasAuthErrorMsg) ventasAuthErrorMsg.textContent = "";
}

function setVentasAuthState(user) {
  if (user && user.email) {
    isVentasAuthenticated = true;
    document.body.classList.remove("auth-checking");
    if (ventasAuthModalOverlay) ventasAuthModalOverlay.hidden = true;
    if (authVentasUserBar) authVentasUserBar.hidden = false;
    if (authVentasEmailText) {
      const short = user.displayName || user.email.split("@")[0];
      authVentasEmailText.textContent = short;
      if (authVentasEmailText.parentElement) {
        authVentasEmailText.parentElement.title = `Sesión activa: ${user.email}`;
      }
    }
    if (btnNewManualSale) btnNewManualSale.disabled = false;
    if (btnExportCSV) btnExportCSV.disabled = false;

    // Cargar catálogo/tarifas desde config/catalogo antes de cargar ventas
    initCatalog().finally(() => {
      loadSales();
    });
    ensureLucideIconsReady();
  } else {
    isVentasAuthenticated = false;
    // Si intenta ingresar por la URL sin sesión activa, redirige inmediatamente al inicio
    window.location.replace("catalogo.html");
  }
}

// Toggle mostrar / ocultar contraseña en el modal de ventas
if (btnToggleVentasAuthPassword && ventasAuthPassword) {
  btnToggleVentasAuthPassword.addEventListener("click", () => {
    const isPass = ventasAuthPassword.type === "password";
    ventasAuthPassword.type = isPass ? "text" : "password";
    if (ventasEyeOpen && ventasEyeClosed) {
      ventasEyeOpen.style.display = isPass ? "none" : "";
      ventasEyeClosed.style.display = isPass ? "" : "none";
    }
    btnToggleVentasAuthPassword.setAttribute("title", isPass ? "Ocultar contraseña" : "Mostrar contraseña");
    ensureLucideIconsReady();
  });
}

// Submit del formulario de inicio de sesión en ventas
if (ventasAuthForm) {
  ventasAuthForm.addEventListener("submit", async e => {
    e.preventDefault();
    clearVentasAuthError();

    const email = (ventasAuthEmail?.value || "").trim();
    const password = ventasAuthPassword?.value || "";

    if (!email || !password) {
      showVentasAuthError("Ingresa tu correo y contraseña.");
      return;
    }

    if (btnSubmitVentasAuth) btnSubmitVentasAuth.disabled = true;
    if (ventasAuthSpinner) ventasAuthSpinner.hidden = false;
    if (ventasAuthBtnText) ventasAuthBtnText.textContent = "Verificando...";

    try {
      const res = await loginWithEmail(email, password);
      if (res.success) {
        clearVentasAuthError();
        if (ventasAuthPassword) ventasAuthPassword.value = "";
        setVentasAuthState(res.user);
      } else {
        showVentasAuthError(res.message || "Error al iniciar sesión.");
      }
    } catch (err) {
      showVentasAuthError(err.message || "Ocurrió un error inesperado al conectar.");
    } finally {
      if (btnSubmitVentasAuth) btnSubmitVentasAuth.disabled = false;
      if (ventasAuthSpinner) ventasAuthSpinner.hidden = true;
      if (ventasAuthBtnText) ventasAuthBtnText.textContent = "Ingresar";
      ensureLucideIconsReady();
    }
  });
}

// Cerrar sesión
if (btnVentasLogout) {
  btnVentasLogout.addEventListener("click", async () => {
    try {
      await logoutUser();
      setVentasAuthState(null);
    } catch (err) {
      console.error("Error al salir:", err);
    }
  });
}

// Control de Modo Claro / Modo Oscuro
function initVentasTheme() {
  const toggleBtn = document.getElementById("themeToggleBtn");
  if (!toggleBtn) return;

  const updateToggleLabels = () => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    toggleBtn.setAttribute("aria-label", isDark ? "Cambiar a modo claro" : "Cambiar a modo oscuro");
    toggleBtn.setAttribute("title", isDark ? "Cambiar a modo claro" : "Cambiar a modo oscuro");
  };

  updateToggleLabels();

  toggleBtn.addEventListener("click", () => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    if (isDark) {
      document.documentElement.removeAttribute("data-theme");
      localStorage.setItem("notes_theme", "light");
    } else {
      document.documentElement.setAttribute("data-theme", "dark");
      localStorage.setItem("notes_theme", "dark");
    }
    updateToggleLabels();
    ensureLucideIconsReady();
  });
}

initVentasTheme();
initFontSizeControls();

// Timeout de resguardo: si en 2.5 segundos no hay sesión activa, redirigir al inicio
const authRedirectTimer = setTimeout(() => {
  if (!isVentasAuthenticated) {
    window.location.replace("catalogo.html");
  }
}, 2500);

// Arranque reactivo protegido
onAuthStatusChange(user => {
  clearTimeout(authRedirectTimer);
  setVentasAuthState(user);
});
