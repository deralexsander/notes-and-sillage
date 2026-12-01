// Configuración e integración de Firebase Cloud Firestore y Auth para Notes & Sillage
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  query,
  orderBy,
  addDoc,
  deleteDoc,
  updateDoc,
  serverTimestamp,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

// Credenciales del proyecto en Firebase
export const firebaseConfig = {
  apiKey: "AIzaSyCjiuDt7kSE90Mvi0MEmJiZOpA8Ax-R9Fo",
  authDomain: "notesandsillage.firebaseapp.com",
  projectId: "notesandsillage",
  storageBucket: "notesandsillage.firebasestorage.app",
  messagingSenderId: "999317713654",
  appId: "1:999317713654:web:ed8c994a705e01522d32d7"
};

// Inicializar servicios
export const app = initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

window.firebaseApp = app;
window.firebaseDb = db;
window.firebaseAuth = auth;

// Helper de autenticación con Firebase (Email / Password)
export async function loginWithEmail(email, password) {
  try {
    const cleanEmail = (email || "").trim();
    if (!cleanEmail || !password) {
      return { success: false, message: "Por favor ingresa tu correo y contraseña." };
    }
    const userCredential = await signInWithEmailAndPassword(auth, cleanEmail, password);
    return { success: true, user: userCredential.user };
  } catch (error) {
    console.warn("Fallo de autenticación Firebase:", error.code, error.message);
    let message = "No fue posible iniciar sesión. Verifica tus datos.";
    switch (error.code) {
      case "auth/invalid-credential":
      case "auth/wrong-password":
      case "auth/user-not-found":
        message = "El correo o la contraseña ingresada son incorrectos.";
        break;
      case "auth/invalid-email":
        message = "El correo electrónico no tiene un formato válido.";
        break;
      case "auth/user-disabled":
        message = "Esta cuenta ha sido inhabilitada en Firebase.";
        break;
      case "auth/too-many-requests":
        message = "Demasiados intentos fallidos. Inténtalo de nuevo en unos minutos.";
        break;
      case "auth/network-request-failed":
        message = "Error de conexión. Verifica tu conexión a internet.";
        break;
      default:
        message = error.message || message;
    }
    return { success: false, code: error.code, message };
  }
}

export async function logoutUser() {
  try {
    await signOut(auth);
    return { success: true };
  } catch (error) {
    console.error("Error al cerrar sesión:", error);
    return { success: false, message: error.message };
  }
}

export function onAuthStatusChange(callback) {
  return onAuthStateChanged(auth, callback);
}

export function getCurrentUser() {
  return auth.currentUser;
}

const CACHE_KEY = "notes_catalog_cache_v4";

export const DEFAULT_CATALOG_CONFIG = {
  vendedorWhatsApp: "56968787862",
  standardPrices: {
    "100ml": 17000,
    "50ml": 11000,
    "20ml": 6500
  },
  linePrices: {
    Q: { "100ml": 26000, "50ml": 17000, "20ml": 9500 },
    J: { "50ml": 8000, "20ml": 5000, default: 8000 },
    S: { "400ml": 6000, "500ml": 7000, default: 6000 },
    Z: { default: 3900 }
  },
  specialPrices: {
    "T-03": 13600,
    "T-04": 7650,
    "SPLASH": 6600,
    "B-101": 6600,
    "B101": 6600
  },
  supplierCosts: {
    standard: { "100ml": 8500, "50ml": 5500, "20ml": 3250 },
    Q: { "100ml": 13000, "50ml": 8500, "20ml": 4750 },
    J: { "50ml": 4000, "20ml": 2500, default: 4000 },
    S: { default: 3000 },
    Z: { default: 3900 },
    "T-03": 8000,
    "T-04": 4500,
    "SPLASH": 3300,
    "B-101": 3300,
    "B101": 3300
  }
};

function mergeCatalogConfig(rawCfg = {}) {
  const rawLines = rawCfg.linePrices || {};
  const rawCosts = rawCfg.supplierCosts || {};
  return {
    vendedorWhatsApp: rawCfg.vendedorWhatsApp || DEFAULT_CATALOG_CONFIG.vendedorWhatsApp,
    standardPrices: {
      ...DEFAULT_CATALOG_CONFIG.standardPrices,
      ...(rawCfg.standardPrices || {})
    },
    linePrices: {
      Q: { ...DEFAULT_CATALOG_CONFIG.linePrices.Q, ...(rawLines.Q || {}) },
      J: { ...DEFAULT_CATALOG_CONFIG.linePrices.J, ...(rawLines.J || {}) },
      S: { ...DEFAULT_CATALOG_CONFIG.linePrices.S, ...(rawLines.S || {}) },
      Z: { ...DEFAULT_CATALOG_CONFIG.linePrices.Z, ...(rawLines.Z || {}) }
    },
    specialPrices: {
      ...DEFAULT_CATALOG_CONFIG.specialPrices,
      ...(rawCfg.specialPrices || {})
    },
    supplierCosts: {
      ...DEFAULT_CATALOG_CONFIG.supplierCosts,
      ...rawCosts,
      standard: { ...DEFAULT_CATALOG_CONFIG.supplierCosts.standard, ...(rawCosts.standard || {}) },
      Q: { ...DEFAULT_CATALOG_CONFIG.supplierCosts.Q, ...(rawCosts.Q || {}) },
      J: { ...DEFAULT_CATALOG_CONFIG.supplierCosts.J, ...(rawCosts.J || {}) },
      S: { ...DEFAULT_CATALOG_CONFIG.supplierCosts.S, ...(rawCosts.S || {}) },
      Z: { ...DEFAULT_CATALOG_CONFIG.supplierCosts.Z, ...(rawCosts.Z || {}) }
    }
  };
}

export function getCatalogPricingConfig() {
  return mergeCatalogConfig(window.CatalogData || {});
}

// 1. Cargar caché previo de inmediato para render ultra rápido
try {
  const cached = localStorage.getItem(CACHE_KEY);
  if (cached) {
    const parsed = JSON.parse(cached);
    if (parsed && Array.isArray(parsed.products) && parsed.products.length > 0) {
      window.CatalogData = {
        ...mergeCatalogConfig(parsed),
        products: parsed.products
      };
      window.dispatchEvent(new CustomEvent("catalog:ready", { detail: window.CatalogData }));
    }
  }
} catch (e) {
  console.warn("No se pudo leer la caché local del catálogo:", e);
}

// 2. Función para obtener catálogo en vivo desde Firestore
export async function loadCatalogFromFirestore() {
  try {
    let mergedCfg = mergeCatalogConfig();

    // A. Obtener configuración general (y completar mapas faltantes en config/catalogo si hay sesión admin)
    try {
      const configRef = doc(db, "config", "catalogo");
      const configSnap = await getDoc(configRef);
      if (configSnap.exists()) {
        const cfgData = configSnap.data();
        mergedCfg = mergeCatalogConfig(cfgData);

        if (auth.currentUser) {
          const missingFields = {};
          if (!cfgData.linePrices) missingFields.linePrices = mergedCfg.linePrices;
          if (!cfgData.specialPrices) missingFields.specialPrices = mergedCfg.specialPrices;
          if (!cfgData.supplierCosts) missingFields.supplierCosts = mergedCfg.supplierCosts;

          if (Object.keys(missingFields).length > 0) {
            try {
              await setDoc(configRef, missingFields, { merge: true });
            } catch (syncErr) {
              console.warn("No se pudieron guardar tarifas faltantes en config/catalogo:", syncErr);
            }
          }
        }
      }
    } catch (cfgErr) {
      console.warn("No se pudo obtener config/catalogo:", cfgErr);
    }

    // B. Obtener lista de productos (incluyendo los que no tienen campo "order", como los Z)
    const prodCol = collection(db, "productos");
    const querySnapshot = await getDocs(prodCol);

    const products = [];
    querySnapshot.forEach(docSnap => {
      const data = docSnap.data();
      if (data.active !== false) {
        products.push({
          id: docSnap.id,
          ...data,
          code: data.code || docSnap.id,
          name: data.name || data.fragrance || docSnap.id
        });
      }
    });

    products.sort((a, b) => {
      const orderA = typeof a.order === "number" ? a.order : 999999;
      const orderB = typeof b.order === "number" ? b.order : 999999;
      if (orderA !== orderB) return orderA - orderB;
      return String(a.code || "").localeCompare(String(b.code || ""), "es", { numeric: true });
    });

    if (products.length > 0) {
      const catalogData = {
        ...mergedCfg,
        products
      };

      window.CatalogData = catalogData;

      // Guardar en caché local
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(catalogData));
      } catch (cacheErr) {
        console.warn("No se pudo guardar la caché:", cacheErr);
      }

      window.dispatchEvent(new CustomEvent("catalog:ready", { detail: catalogData }));
      window.dispatchEvent(new CustomEvent("catalog:updated", { detail: catalogData }));
      return catalogData;
    }
  } catch (err) {
    console.error("Error al cargar productos desde Firestore:", err);
  }

  return window.CatalogData || null;
}
// Helper para calcular costos y ganancias unitarias según tarifas leídas desde config/catalogo
export function getUnitFinancials(code, size, unitPrice) {
  const normCode = (code || "").toUpperCase().trim();
  const hyphenCode = normCode.replace(/^([A-Z]+)-?(\d+)$/, "$1-$2");
  const cleanSize = (size || "").toLowerCase().replace(/\s+/g, "");
  const costs = getCatalogPricingConfig().supplierCosts;

  let unitCost = 0;

  // Tarifas explícitas por código en config/catalogo (T-03, T-04, SPLASH, B-101, etc.)
  if (typeof costs[normCode] === "number") {
    unitCost = costs[normCode];
  } else if (typeof costs[hyphenCode] === "number") {
    unitCost = costs[hyphenCode];
  } else if (normCode.startsWith("SPLASH")) {
    unitCost = costs.SPLASH ?? 3300;
  } else if (/^S-?\d+/.test(normCode)) {
    unitCost = costs.S?.default ?? 3000;
  } else if (/^Z-?\d+/.test(normCode)) {
    unitCost = costs.Z?.default ?? 3900;
  } else if (normCode.startsWith("Q")) {
    unitCost = costs.Q?.[cleanSize] ?? costs.Q?.["100ml"] ?? 13000;
  } else if (normCode.startsWith("J")) {
    unitCost = costs.J?.[cleanSize] ?? costs.J?.default ?? 4000;
  } else if (typeof costs.standard?.[cleanSize] === "number") {
    unitCost = costs.standard[cleanSize];
  } else {
    // Estimación genérica de 50% de margen si no coincide
    unitCost = Math.round((Number(unitPrice) || 0) * 0.5);
  }

  const priceNum = Number(unitPrice) || 0;
  // La ganancia real es el precio de venta cobrado menos el costo del producto
  const unitProfit = Math.max(0, priceNum - unitCost);

  return { unitCost, unitProfit };
}

// 3. Registrar venta en Firestore (Colección 'ventas' y 'pedidos')
export async function recordSale(saleData) {
  try {
    const {
      customerName,
      customerPhone,
      institution = "",
      items,
      origin = "WhatsApp / Catálogo Web",
      notes = "",
      estado = "Pendiente",
      pagado,
      confirmado
    } = saleData;

    let totalVenta = 0;
    let totalCosto = 0;
    let totalGanancia = 0;
    let totalUnidades = 0;

    const enrichedItems = (items || []).map(item => {
      const qty = Number(item.qty) || 1;
      const unitPrice = Number(item.unitPrice) || 0;
      const fin = getUnitFinancials(item.code, item.size, unitPrice);
      const unitCost = typeof item.unitCost === "number" ? item.unitCost : fin.unitCost;
      const unitProfit = typeof item.unitProfit === "number" ? item.unitProfit : Math.max(0, unitPrice - unitCost);
      
      const subtotal = unitPrice * qty;
      const subtotalCosto = unitCost * qty;
      const subtotalGanancia = unitProfit * qty;

      totalVenta += subtotal;
      totalCosto += subtotalCosto;
      totalGanancia += subtotalGanancia;
      totalUnidades += qty;

      return {
        code: item.code || "",
        name: item.name || "",
        size: item.size || "",
        qty: qty,
        unitPrice: unitPrice,
        unitCost: unitCost,
        unitProfit: unitProfit,
        subtotal: subtotal,
        subtotalCosto: subtotalCosto,
        subtotalGanancia: subtotalGanancia,
        esCostoCero: unitCost === 0,
        esRegaloCliente: unitPrice === 0,
        estado: item.estado || estado || "Pendiente",
        pagado: typeof item.pagado === "boolean" ? item.pagado : (typeof pagado === "boolean" ? pagado : false),
        confirmado: typeof item.confirmado === "boolean" ? item.confirmado : (typeof confirmado === "boolean" ? confirmado : false)
      };
    });

    const now = new Date();
    const codigoVenta = `VTA-${now.getFullYear().toString().slice(-2)}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${Math.floor(1000 + Math.random() * 9000)}`;

    const ventaDoc = {
      codigoVenta: codigoVenta,
      cliente: {
        nombre: (customerName || "Cliente").trim(),
        telefono: (customerPhone || "").trim(),
        institucion: (institution || saleData.institution || "").trim()
      },
      items: enrichedItems,
      totales: {
        totalVenta: totalVenta,
        totalCosto: totalCosto,
        totalGanancia: totalGanancia,
        totalUnidades: totalUnidades,
        margenPorcentaje: totalVenta > 0 ? Number(((totalGanancia / totalVenta) * 100).toFixed(1)) : 50.0
      },
      estado: estado || "Pendiente",
      origen: origin,
      notas: notes,
      pagado: typeof pagado === "boolean" ? pagado : false,
      confirmado: typeof confirmado === "boolean" ? confirmado : false,
      createdAt: serverTimestamp(),
      fechaISO: now.toISOString(),
      fechaLegible: now.toLocaleString("es-CL", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      })
    };

    // Guardar en la colección 'ventas' (Historial de ventas principal)
    const ventasRef = collection(db, "ventas");
    const docRef = await addDoc(ventasRef, ventaDoc);

    // Guardar en 'pedidos' para compatibilidad
    try {
      const pedidosRef = collection(db, "pedidos");
      await addDoc(pedidosRef, {
        ...ventaDoc,
        idVenta: docRef.id
      });
    } catch (e) {}

    const result = { id: docRef.id, ...ventaDoc };
    window.dispatchEvent(new CustomEvent("sale:recorded", { detail: result }));
    return result;
  } catch (err) {
    console.error("Error al registrar venta en Firestore:", err);
    throw err;
  }
}

// 4. Obtener historial completo de ventas desde Firestore
export async function getSalesHistory() {
  try {
    const ventasRef = collection(db, "ventas");
    const snap = await getDocs(ventasRef);

    const sales = [];
    snap.forEach(docSnap => {
      const d = docSnap.data();
      const date = d.createdAt?.toDate ? d.createdAt.toDate() : (d.fechaISO ? new Date(d.fechaISO) : new Date());
      sales.push({
        id: docSnap.id,
        ...d,
        createdAtDate: date
      });
    });

    // Ordenar de más reciente a más antiguo
    sales.sort((a, b) => b.createdAtDate - a.createdAtDate);
    return sales;
  } catch (err) {
    console.error("Error al consultar historial de ventas:", err);
    return [];
  }
}

// 4.1 Suscripción en tiempo real a la colección de ventas
export function subscribeToSales(callback) {
  try {
    const ventasRef = collection(db, "ventas");
    return onSnapshot(ventasRef, (snap) => {
      const sales = [];
      snap.forEach(docSnap => {
        const d = docSnap.data();
        const date = d.createdAt?.toDate ? d.createdAt.toDate() : (d.fechaISO ? new Date(d.fechaISO) : new Date());
        sales.push({
          id: docSnap.id,
          ...d,
          createdAtDate: date
        });
      });
      sales.sort((a, b) => b.createdAtDate - a.createdAtDate);
      if (typeof callback === "function") {
        callback(sales);
      }
    }, (err) => {
      console.warn("Error en suscripción en vivo a ventas:", err);
    });
  } catch (err) {
    console.error("Error al suscribir listener de ventas:", err);
    return () => {};
  }
}

// 5. Métricas financieras acumuladas
export async function getSalesSummary() {
  const sales = await getSalesHistory();
  return sales.reduce((acc, sale) => {
    const t = sale.totales || {};
    acc.totalIngresos += Number(t.totalVenta) || 0;
    acc.totalCostos += Number(t.totalCosto) || 0;
    acc.totalGanancias += Number(t.totalGanancia) || 0;
    acc.totalUnidades += Number(t.totalUnidades) || 0;
    acc.totalVentasCount += 1;
    return acc;
  }, {
    totalIngresos: 0,
    totalCostos: 0,
    totalGanancias: 0,
    totalUnidades: 0,
    totalVentasCount: 0
  });
}

// 6. Actualizar múltiples filas de venta en Firestore de forma atómica y sin carreras
export async function updateMultipleSaleRows(rowUpdates) {
  if (!Array.isArray(rowUpdates) || rowUpdates.length === 0) return true;

  try {
    // Agrupar cambios por saleId para asegurar que cada documento de Firestore
    // se actualice de forma atómica y sin colisiones entre ítems de la misma venta
    const bySaleId = new Map();
    rowUpdates.forEach(({ saleId, code, size, changes }) => {
      if (!saleId) return;
      if (!bySaleId.has(saleId)) {
        bySaleId.set(saleId, { byExact: new Map(), byCode: new Map() });
      }
      const entry = bySaleId.get(saleId);
      if (size) {
        entry.byExact.set(`${code}___${size}`, changes || {});
      }
      entry.byCode.set(code, changes || {});
    });

    const docPromises = [];

    for (const [saleId, entry] of bySaleId.entries()) {
      docPromises.push((async () => {
        const docRef = doc(db, "ventas", saleId);
        const snap = await getDoc(docRef);
        if (!snap.exists()) return false;

        const data = snap.data();
        let updatedItems = data.items;
        const rootChanges = {};
        let touchedFinancials = false;

        if (Array.isArray(data.items)) {
          updatedItems = data.items.map(it => {
            const exactKey = `${it.code}___${it.size}`;
            const ch = entry.byExact.get(exactKey) || entry.byCode.get(it.code);
            if (ch) {
              if (ch.unitCost !== undefined || ch.unitPrice !== undefined || ch.subtotalCosto !== undefined) {
                touchedFinancials = true;
              }
              return { ...it, ...ch };
            }
            return it;
          });
          const allPaid = updatedItems.every(it => it.pagado === true);
          rootChanges.pagado = allPaid;

          if (touchedFinancials && updatedItems.length > 0) {
            let totalVenta = 0;
            let totalCosto = 0;
            let totalGanancia = 0;
            let totalUnidades = 0;
            updatedItems.forEach(it => {
              const q = Number(it.qty) || 1;
              const up = Number(it.unitPrice) || 0;
              const uc = Number(it.unitCost) || 0;
              const ug = typeof it.unitProfit === "number" ? it.unitProfit : Math.max(0, up - uc);
              totalVenta += up * q;
              totalCosto += uc * q;
              totalGanancia += ug * q;
              totalUnidades += q;
            });
            rootChanges.totales = {
              ...(data.totales || {}),
              totalVenta,
              totalCosto,
              totalGanancia,
              totalUnidades,
              margenPorcentaje: totalVenta > 0 ? Number(((totalGanancia / totalVenta) * 100).toFixed(1)) : 50.0
            };
          }
        }

        // Aplicar cambios que correspondan a nivel de documento raíz
        const allChanges = [...entry.byExact.values(), ...entry.byCode.values()];
        for (const ch of allChanges) {
          if (ch.fechaPedidoProveedor !== undefined && !Array.isArray(data.items)) {
            rootChanges.fechaPedidoProveedor = ch.fechaPedidoProveedor;
          }
          if (ch.idPedidoProveedor !== undefined && !Array.isArray(data.items)) {
            rootChanges.idPedidoProveedor = ch.idPedidoProveedor;
          }
          if (ch.pagado !== undefined && !Array.isArray(data.items)) {
            rootChanges.pagado = ch.pagado;
          }
          if (ch.confirmado !== undefined && !Array.isArray(data.items)) {
            rootChanges.confirmado = ch.confirmado;
          }
          if (ch.estado !== undefined && !Array.isArray(data.items)) {
            rootChanges.estado = ch.estado;
          }
          if (ch.avisoRecepcionEnviado !== undefined && !Array.isArray(data.items)) {
            rootChanges.avisoRecepcionEnviado = ch.avisoRecepcionEnviado;
          }
          if (ch.avisoPedidoEnviado !== undefined && !Array.isArray(data.items)) {
            rootChanges.avisoPedidoEnviado = ch.avisoPedidoEnviado;
          }
        }

        const updateObj = {
          ...rootChanges,
          ...(Array.isArray(updatedItems) ? { items: updatedItems } : {})
        };

        await updateDoc(docRef, updateObj);
        return true;
      })());
    }

    const results = await Promise.all(docPromises);
    if (results.some(result => !result)) {
      throw new Error("No se encontró una o más ventas para actualizar en Firestore");
    }
    return true;
  } catch (err) {
    console.error("Error al actualizar filas de venta en Firestore:", err);
    throw err;
  }
}

// 6.1 Actualizar campos de una venta en Firestore (compatibilidad individual)
export async function updateSaleRow(saleId, itemCode, changes) {
  return updateMultipleSaleRows([{ saleId, code: itemCode, changes }]);
}

// 7. Eliminar venta o ítem de venta en Firestore
export async function deleteSaleRow(saleId, itemCode) {
  try {
    const docRef = doc(db, "ventas", saleId);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return true;

    const data = snap.data();
    if (!Array.isArray(data.items) || data.items.length <= 1) {
      await deleteDoc(docRef);
      return true;
    }

    const remainingItems = data.items.filter(it => it.code !== itemCode);
    if (remainingItems.length === 0) {
      await deleteDoc(docRef);
      return true;
    }

    let totalVenta = 0;
    let totalCosto = 0;
    let totalGanancia = 0;
    let totalUnidades = 0;

    remainingItems.forEach(it => {
      const q = Number(it.qty) || 1;
      totalVenta += (Number(it.unitPrice) || 0) * q;
      totalCosto += (Number(it.unitCost) || 0) * q;
      totalGanancia += (Number(it.unitProfit) || 0) * q;
      totalUnidades += q;
    });

    const margenPorcentaje = totalVenta > 0 ? Number(((totalGanancia / totalVenta) * 100).toFixed(1)) : 50.0;

    await updateDoc(docRef, {
      items: remainingItems,
      totales: {
        totalVenta,
        totalCosto,
        totalGanancia,
        totalUnidades,
        margenPorcentaje
      }
    });

    return true;
  } catch (err) {
    console.error("Error al eliminar venta en Firestore:", err);
    throw err;
  }
}

// 8. Actualizar completamente una fila/venta editada (fecha, cliente, producto, ml, cant, precio, estado)
export async function updateFullSaleRow(saleId, oldCode, updatedData) {
  try {
    const docRef = doc(db, "ventas", saleId);
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      throw new Error(`La venta ${saleId} no existe en Firestore`);
    }

    const currentData = snap.data();
    const {
      dateVal,
      customerName,
      customerPhone = "",
      institution = "",
      product,
      size,
      qty,
      unitPrice,
      unitCost,
      unitProfit,
      estado,
      pagado,
      confirmado
    } = updatedData;

    // Fechas
    const fechaISO = dateVal ? new Date(`${dateVal}T12:00:00.000Z`).toISOString() : (currentData.fechaISO || new Date().toISOString());
    let fechaLegible = currentData.fechaLegible || "";
    if (dateVal && dateVal.includes("-")) {
      const parts = dateVal.split("-");
      if (parts.length === 3) {
        fechaLegible = `${parts[2]}-${parts[1]}-${parts[0]}`;
      }
    }

    // Cliente
    const cliente = {
      nombre: customerName,
      telefono: customerPhone || "",
      institucion: institution || ""
    };

    const origen = institution ? `Venta Directa (${institution})` : (currentData.origen || "Venta Directa");
    const notes = institution ? `Institución: ${institution}` : (currentData.notes || "");

    // Actualizar ítems
    let currentItems = Array.isArray(currentData.items) && currentData.items.length > 0 ? [...currentData.items] : [];
    let itemReplaced = false;

    const updatedItems = currentItems.map(it => {
      if (!itemReplaced && (!oldCode || it.code === oldCode)) {
        itemReplaced = true;
        return {
          ...it,
          code: product.code || oldCode || "S/C",
          name: product.name || it.name || "Perfume",
          size: size,
          qty: qty,
          unitPrice: unitPrice,
          unitCost: unitCost,
          unitProfit: unitProfit,
          subtotal: unitPrice * qty,
          subtotalCosto: unitCost * qty,
          subtotalGanancia: unitProfit * qty,
          esCostoCero: unitCost === 0,
          esRegaloCliente: unitPrice === 0,
          estado: estado,
          avisoRecepcionEnviado: ((it.estado || "").toLowerCase().trim() !== "recepcionado" && (estado || "").toLowerCase().trim() === "recepcionado")
            ? false
            : (it.avisoRecepcionEnviado || false),
          avisoPedidoEnviado: ((it.estado || "").toLowerCase().trim() !== "pedido" && (estado || "").toLowerCase().trim() === "pedido")
            ? false
            : (it.avisoPedidoEnviado || false),
          pagado: pagado,
          confirmado: confirmado
        };
      }
      return it;
    });

    if (!itemReplaced) {
      updatedItems.push({
        code: product.code || oldCode || "S/C",
        name: product.name || "Perfume",
        size: size,
        qty: qty,
        unitPrice: unitPrice,
        unitCost: unitCost,
        unitProfit: unitProfit,
        subtotal: unitPrice * qty,
        subtotalCosto: unitCost * qty,
        subtotalGanancia: unitProfit * qty,
        estado: estado,
        avisoPedidoEnviado: false,
        pagado: pagado,
        confirmado: confirmado
      });
    }

    // Recalcular totales generales
    let totalVenta = 0;
    let totalCosto = 0;
    let totalGanancia = 0;
    let totalUnidades = 0;
    let allPagado = true;
    let allConfirmado = true;

    updatedItems.forEach(it => {
      const q = Number(it.qty) || 1;
      const up = Number(it.unitPrice) || 0;
      const uc = Number(it.unitCost) || 0;
      const ug = typeof it.unitProfit === "number" ? it.unitProfit : (up - uc);

      totalVenta += up * q;
      totalCosto += uc * q;
      totalGanancia += ug * q;
      totalUnidades += q;

      if (!it.pagado) allPagado = false;
      if (!it.confirmado) allConfirmado = false;
    });

    const margenPorcentaje = totalVenta > 0 ? Number(((totalGanancia / totalVenta) * 100).toFixed(1)) : 50.0;

    await updateDoc(docRef, {
      fechaISO,
      fechaLegible,
      cliente,
      origen,
      notes,
      items: updatedItems,
      totales: {
        totalVenta,
        totalCosto,
        totalGanancia,
        totalUnidades,
        margenPorcentaje
      },
      estado: updatedItems.length === 1 ? estado : (currentData.estado || estado),
      pagado: allPagado,
      confirmado: allConfirmado
    });

    return true;
  } catch (err) {
    console.error("Error al actualizar venta completa en Firestore:", err);
    throw err;
  }
}

// 8.1 Actualizar venta completa con múltiples ítems editados
export async function updateSaleWithMultipleItems(saleId, customerData, itemsList) {
  try {
    const docRef = doc(db, "ventas", saleId);
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      throw new Error(`La venta ${saleId} no existe en Firestore`);
    }

    const currentData = snap.data();
    const { dateVal, customerName, customerPhone = "", institution = "" } = customerData;

    const fechaISO = dateVal ? new Date(`${dateVal}T12:00:00.000Z`).toISOString() : (currentData.fechaISO || new Date().toISOString());
    let fechaLegible = currentData.fechaLegible || "";
    if (dateVal && dateVal.includes("-")) {
      const parts = dateVal.split("-");
      if (parts.length === 3) {
        fechaLegible = `${parts[2]}-${parts[1]}-${parts[0]}`;
      }
    }

    const cliente = {
      nombre: customerName,
      telefono: customerPhone || "",
      institucion: institution || ""
    };

    const origen = institution ? `Venta Directa (${institution})` : (currentData.origen || "Venta Directa");
    const notes = institution ? `Institución: ${institution}` : (currentData.notes || "");

    let totalVenta = 0;
    let totalCosto = 0;
    let totalGanancia = 0;
    let totalUnidades = 0;
    let allPagado = true;
    let allConfirmado = true;

    const enrichedItems = itemsList.map(it => {
      const qty = Number(it.qty) || 1;
      const unitPrice = Number(it.unitPrice) || 0;
      const unitCost = Number(it.unitCost) || 0;
      const unitProfit = typeof it.unitProfit === "number" ? it.unitProfit : Math.max(0, unitPrice - unitCost);
      const subtotal = unitPrice * qty;
      const subtotalCosto = unitCost * qty;
      const subtotalGanancia = unitProfit * qty;

      totalVenta += subtotal;
      totalCosto += subtotalCosto;
      totalGanancia += subtotalGanancia;
      totalUnidades += qty;

      if (!it.pagado) allPagado = false;
      if (!it.confirmado) allConfirmado = false;

      return {
        code: it.code || "S/C",
        name: it.fragrance || it.name || "Perfume",
        size: it.size || "100 ml",
        qty: qty,
        unitPrice: unitPrice,
        unitCost: unitCost,
        unitProfit: unitProfit,
        subtotal: subtotal,
        subtotalCosto: subtotalCosto,
        subtotalGanancia: subtotalGanancia,
        esCostoCero: unitCost === 0,
        esRegaloCliente: unitPrice === 0,
        estado: it.estado || "Entregado",
        pagado: it.pagado !== false,
        confirmado: it.confirmado !== false,
        avisoRecepcionEnviado: it.avisoRecepcionEnviado || false,
        avisoPedidoEnviado: it.avisoPedidoEnviado || false,
        ...(it.fechaPedidoProveedor ? { fechaPedidoProveedor: it.fechaPedidoProveedor } : {}),
        ...(it.idPedidoProveedor ? { idPedidoProveedor: it.idPedidoProveedor } : {}),
        ...(typeof it.montoPagado === "number" ? { montoPagado: it.montoPagado } : {}),
        ...(typeof it.saldoPendiente === "number" ? { saldoPendiente: it.saldoPendiente } : {}),
        ...(it.isGift !== undefined ? { isGift: Boolean(it.isGift) } : {})
      };
    });

    const margenPorcentaje = totalVenta > 0 ? Number(((totalGanancia / totalVenta) * 100).toFixed(1)) : 50.0;

    await updateDoc(docRef, {
      fechaISO,
      fechaLegible,
      cliente,
      origen,
      notes,
      items: enrichedItems,
      totales: {
        totalVenta,
        totalCosto,
        totalGanancia,
        totalUnidades,
        margenPorcentaje
      },
      pagado: allPagado,
      confirmado: allConfirmado
    });

    return true;
  } catch (err) {
    console.error("Error al actualizar venta con múltiples ítems:", err);
    throw err;
  }
}

// 9. Sincronizar y actualizar retroactivamente pedidos anteriores de un cliente si faltaba teléfono o institución
export async function syncCustomerInfoToPastSales(customerName, phone, institution) {
  const cleanName = (customerName || "").trim();
  const cleanPhone = (phone || "").trim();
  const cleanInst = (institution || "").trim();

  if (!cleanName || (!cleanPhone && !cleanInst)) {
    return { updatedCount: 0 };
  }

  const normalizedTarget = cleanName
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  let updatedCount = 0;
  const updatePromises = [];

  try {
    const ventasRef = collection(db, "ventas");
    const snap = await getDocs(ventasRef);

    snap.forEach(docSnap => {
      const data = docSnap.data();
      const existingName = data.cliente?.nombre || "";
      const normalizedExisting = existingName
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/\s+/g, " ")
        .trim();

      if (normalizedExisting && normalizedExisting === normalizedTarget) {
        const existingPhone = (data.cliente?.telefono || "").trim();
        const existingInst = (data.cliente?.institucion || "").trim();

        const needsPhone = cleanPhone && (!existingPhone || existingPhone === "0" || existingPhone.length < 5);
        const needsInst = cleanInst && (!existingInst || existingInst.toLowerCase() === "venta directa");

        if (needsPhone || needsInst) {
          const docRef = doc(db, "ventas", docSnap.id);
          const updates = {};

          if (needsPhone) {
            updates["cliente.telefono"] = cleanPhone;
          }
          if (needsInst) {
            updates["cliente.institucion"] = cleanInst;
            if (!data.origen || data.origen === "Venta Directa") {
              updates.origen = `Venta Directa (${cleanInst})`;
            }
            if (!data.notas || !data.notas.includes("Institución")) {
              updates.notas = data.notas ? `${data.notas} | Institución: ${cleanInst}` : `Institución: ${cleanInst}`;
            }
          }

          updatedCount++;
          updatePromises.push(updateDoc(docRef, updates));
        }
      }
    });

    if (updatePromises.length > 0) {
      await Promise.all(updatePromises);
    }
  } catch (err) {
    console.error("Error sincronizando pedidos anteriores:", err);
    throw err;
  }

  return { updatedCount };
}

// ==========================================================================
// 10. CONFIGURACIÓN DE BALANCES, GASTOS Y ENVÍO GRATIS
// ==========================================================================

export const DEFAULT_BALANCES_CONFIG = {
  envioGratisMinimo: 120000,
  costoEnvioFijo: 6000,
  capitalOctubre: 150000,
  datosBancarios: {
    titular: "Christian Eduardo Fuentealba Reyes",
    rut: "169688192",
    banco: "Mercado Pago",
    tipoCuenta: "Cuenta Vista",
    numeroCuenta: "1040936214",
    email: "christianfuentealba@gmail.com"
  }
};

export async function getBalancesConfig() {
  try {
    const cfgRef = doc(db, "config", "balances");
    const snap = await getDoc(cfgRef);
    if (snap.exists()) {
      const data = snap.data();
      const missingDefaults = {};
      if (data.envioGratisMinimo === undefined) missingDefaults.envioGratisMinimo = DEFAULT_BALANCES_CONFIG.envioGratisMinimo;
      if (data.costoEnvioFijo === undefined) missingDefaults.costoEnvioFijo = DEFAULT_BALANCES_CONFIG.costoEnvioFijo;
      if (data.capitalOctubre === undefined) missingDefaults.capitalOctubre = DEFAULT_BALANCES_CONFIG.capitalOctubre;

      if (auth.currentUser && Object.keys(missingDefaults).length > 0) {
        try {
          await setDoc(cfgRef, missingDefaults, { merge: true });
        } catch (e) {
          console.warn("No se pudo completar campos faltantes en config/balances:", e);
        }
      }

      return {
        ...DEFAULT_BALANCES_CONFIG,
        ...data,
        datosBancarios: {
          ...DEFAULT_BALANCES_CONFIG.datosBancarios,
          ...(data.datosBancarios || {})
        }
      };
    }
    // Si no existe, creamos el documento con los valores predeterminados
    try {
      await setDoc(cfgRef, DEFAULT_BALANCES_CONFIG, { merge: true });
    } catch (e) {
      console.warn("No se pudo inicializar config/balances en Firestore:", e);
    }
    return { ...DEFAULT_BALANCES_CONFIG };
  } catch (err) {
    console.warn("Error leyendo config/balances:", err);
    return { ...DEFAULT_BALANCES_CONFIG };
  }
}

export async function saveBalancesConfig(newConfig) {
  try {
    const cfgRef = doc(db, "config", "balances");
    await setDoc(cfgRef, newConfig, { merge: true });
    return { success: true };
  } catch (err) {
    console.error("Error guardando config/balances:", err);
    throw err;
  }
}

export async function getGastos() {
  try {
    const gastosRef = collection(db, "gastos");
    const snap = await getDocs(gastosRef);
    const list = [];
    snap.forEach(d => {
      const data = d.data();
      list.push({
        id: d.id,
        ...data
      });
    });
    list.sort((a, b) => (b.fecha || "").localeCompare(a.fecha || ""));
    return list;
  } catch (err) {
    console.warn("Error leyendo gastos:", err);
    return [];
  }
}

export async function saveGasto(gastoData) {
  try {
    const gastosRef = collection(db, "gastos");
    const docRef = await addDoc(gastosRef, {
      ...gastoData,
      createdAt: serverTimestamp()
    });
    return { success: true, id: docRef.id };
  } catch (err) {
    console.error("Error guardando gasto:", err);
    throw err;
  }
}

export async function deleteGasto(gastoId) {
  try {
    const docRef = doc(db, "gastos", gastoId);
    await deleteDoc(docRef);
    return { success: true };
  } catch (err) {
    console.error("Error eliminando gasto:", err);
    throw err;
  }
}

// 11. Resumen de pedidos acumulados con estado "Pendiente" y meta de envío gratis
export async function getPendingOrdersSummary() {
  try {
    const [sales, balancesConfig] = await Promise.all([
      getSalesHistory(),
      getBalancesConfig()
    ]);

    const envioGratisMinimo = Number(balancesConfig?.envioGratisMinimo) || 120000;

    let pendingOrdersCount = 0;
    let totalPendingUnits = 0;
    let totalPendingCost = 0;
    let totalPendingSale = 0;

    sales.forEach(s => {
      const items = s.items && s.items.length > 0 ? s.items : [{
        code: s.codigoVenta || "S/C",
        name: s.cliente?.perfume || "Perfume",
        qty: Number(s.totales?.totalUnidades) || 1,
        unitPrice: Number(s.totales?.totalVenta) || 0,
        estado: s.estado || "Pendiente"
      }];

      let hasPending = false;
      items.forEach(it => {
        const itemEstado = it.estado || s.estado || "Pendiente";
        if (itemEstado.toLowerCase().trim() === "pendiente") {
          hasPending = true;
          const q = Number(it.qty) || 1;
          const up = Number(it.unitPrice) || 0;
          let uc = Number(it.unitCost);
          if (isNaN(uc) || uc === 0) {
            uc = getUnitFinancials(it.size || "100 ml", up).costo;
          }
          totalPendingUnits += q;
          totalPendingCost += uc * q;
          totalPendingSale += up * q;
        }
      });

      if (hasPending) {
        pendingOrdersCount++;
      }
    });

    const restanteEnvioGratis = Math.max(0, envioGratisMinimo - totalPendingCost);
    const porcentajeEnvioGratis = Math.min(100, Math.round((totalPendingCost / envioGratisMinimo) * 100));

    return {
      pendingOrdersCount,
      totalPendingUnits,
      totalPendingCost,
      totalPendingSale,
      envioGratisMinimo,
      restanteEnvioGratis,
      porcentajeEnvioGratis
    };
  } catch (err) {
    console.warn("Error obteniendo resumen de pendientes:", err);
    return {
      pendingOrdersCount: 0,
      totalPendingUnits: 0,
      totalPendingCost: 0,
      totalPendingSale: 0,
      envioGratisMinimo: 120000,
      restanteEnvioGratis: 120000,
      porcentajeEnvioGratis: 0
    };
  }
}

// Compatibilidad y APIs Globales
export const saveOrderToFirestore = recordSale;
window.saveOrderToFirestore = recordSale;
window.recordSaleInFirestore = recordSale;
window.getSalesHistory = getSalesHistory;
window.subscribeToSales = subscribeToSales;
window.getSalesSummary = getSalesSummary;
window.updateSaleRow = updateSaleRow;
window.updateMultipleSaleRows = updateMultipleSaleRows;
window.updateFullSaleRow = updateFullSaleRow;
window.updateSaleWithMultipleItems = updateSaleWithMultipleItems;
window.deleteSaleRow = deleteSaleRow;
window.syncCustomerInfoToPastSales = syncCustomerInfoToPastSales;
window.getUnitFinancials = getUnitFinancials;
window.getCatalogPricingConfig = getCatalogPricingConfig;
window.loadCatalogFromFirestore = loadCatalogFromFirestore;
window.loginWithEmail = loginWithEmail;
window.logoutUser = logoutUser;
window.onAuthStatusChange = onAuthStatusChange;
window.getCurrentUser = getCurrentUser;

window.getBalancesConfig = getBalancesConfig;
window.saveBalancesConfig = saveBalancesConfig;
window.getGastos = getGastos;
window.saveGasto = saveGasto;
window.deleteGasto = deleteGasto;
window.getPendingOrdersSummary = getPendingOrdersSummary;

// Sincronizar catálogo
loadCatalogFromFirestore();
