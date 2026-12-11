const http = require("node:http");
const { createHash, randomBytes, timingSafeEqual } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.resolve(__dirname, "..");
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const ORDER_STATUSES = new Set(["new", "accepted", "preparing", "ready", "completed", "cancelled"]);
const ORDER_TYPES = new Set(["table", "delivery-dishes", "delivery-buffet"]);
const PRODUCT_CATEGORIES = new Set([
    "Prato do dia", "Petiscos", "Entradas", "Mariscos", "Refeições",
    "Salgados", "Bebidas", "Coquetéis", "Sobremesas"
]);
const STATUS_LABELS = {
    new: "Novo",
    accepted: "Aceite",
    preparing: "Em preparação",
    ready: "Pronto",
    completed: "Concluído",
    cancelled: "Cancelado"
};
const INITIAL_PRODUCTS = [
    { id: 1, name: "Prato do dia", category: "Prato do dia", description: "Consulte a opção e os acompanhamentos disponíveis.", image: "imagens/pratodoDIa.png" },
    { id: 2, name: "Frango Zambeziano", category: "Refeições", description: "Consulte a nossa equipa para detalhes e acompanhamentos.", image: "imagens/frangoZambeziano.png" },
    { id: 3, name: "Frango Michela", category: "Refeições", description: "Consulte a nossa equipa para detalhes e acompanhamentos.", image: "imagens/frangoMichela.png" },
    { id: 4, name: "Camarão Tigre", category: "Mariscos", description: "Consulte a nossa equipa para detalhes e acompanhamentos.", image: "imagens/camaraoTigre.png" },
    { id: 5, name: "Camarão Panado", category: "Mariscos", description: "Consulte a nossa equipa para detalhes e acompanhamentos.", image: "imagens/camaraopanado.png" },
    { id: 6, name: "Tábua de Marisco", category: "Petiscos", description: "Consulte a nossa equipa sobre a composição e as porções.", image: "imagens/tabuadeMarisco.png" },
    { id: 7, name: "Tábua de Carne", category: "Petiscos", description: "Consulte a nossa equipa sobre a composição e as porções.", image: "imagens/tabuadeCarne.png" },
    { id: 8, name: "Salgadinhos", category: "Salgados", description: "Consulte as opções disponíveis.", image: "imagens/salgadinhos.jpeg" },
    { id: 9, name: "Pizza", category: "Refeições", description: "Consulte a nossa equipa sobre os sabores disponíveis.", image: "imagens/pizza.png" },
    { id: 10, name: "Peixe à Mexicana", category: "Refeições", description: "Consulte a nossa equipa para detalhes e acompanhamentos.", image: "imagens/peixeMexicana.png" },
    { id: 11, name: "Panquecas", category: "Sobremesas", description: "Consulte as opções disponíveis.", image: "imagens/panquecas.png" }
];
const STATIC_FILES = new Map([
    ["/", ["index.html", "text/html; charset=utf-8"]],
    ["/index.html", ["index.html", "text/html; charset=utf-8"]],
    ["/script/app.js", ["script/app.js", "text/javascript; charset=utf-8"]],
    ["/css/style.css", ["css/style.css", "text/css; charset=utf-8"]],
    ["/manager", ["manager/index.html", "text/html; charset=utf-8"]],
    ["/manager/", ["manager/index.html", "text/html; charset=utf-8"]],
    ["/manager/app.js", ["manager/app.js", "text/javascript; charset=utf-8"]],
    ["/manager/style.css", ["manager/style.css", "text/css; charset=utf-8"]]
]);

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function sendJson(response, status, value, headers = {}) {
    response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...headers
    });
    response.end(JSON.stringify(value));
}

function readJson(request, maxBytes = 64 * 1024) {
    return new Promise((resolve, reject) => {
        let body = "";
        let size = 0;
        request.setEncoding("utf8");
        request.on("data", chunk => {
            size += Buffer.byteLength(chunk);
            if (size > maxBytes) {
                reject(new HttpError(413, "O pedido é demasiado grande."));
                request.destroy();
                return;
            }
            body += chunk;
        });
        request.on("end", () => {
            try {
                resolve(JSON.parse(body || "{}"));
            } catch {
                reject(new HttpError(400, "O conteúdo enviado não é válido."));
            }
        });
        request.on("error", reject);
    });
}

function requiredText(value, label, maxLength, allowEmpty = false) {
    if (typeof value !== "string") {
        throw new HttpError(400, `${label} inválido.`);
    }
    const text = value.trim();
    if ((!allowEmpty && !text) || text.length > maxLength) {
        throw new HttpError(400, `${label} inválido.`);
    }
    return text;
}

function requiredObject(value, label) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        throw new HttpError(400, `${label} inválido.`);
    }
    return value;
}

function getSessionToken(request) {
    const cookies = (request.headers.cookie || "").split(";");
    const sessionCookie = cookies.map(cookie => cookie.trim()).find(cookie => cookie.startsWith("qm_session="));
    return sessionCookie ? sessionCookie.slice("qm_session=".length) : "";
}

function createApp(options = {}) {
    const adminPassword = options.adminPassword || process.env.ADMIN_PASSWORD || "";
    if (adminPassword.length < 12) {
        throw new Error("Defina ADMIN_PASSWORD com pelo menos 12 caracteres.");
    }

    const dataDirectory = options.dataDirectory || process.env.DATA_DIR || path.join(ROOT, "data");
    const databasePath = options.databasePath || path.join(dataDirectory, "orders.sqlite");
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });

    const database = new DatabaseSync(databasePath);
    database.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            table_number TEXT NOT NULL,
            customer_name TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            order_type TEXT NOT NULL DEFAULT 'table',
            delivery_phone TEXT NOT NULL DEFAULT '',
            delivery_address TEXT NOT NULL DEFAULT '',
            delivery_date TEXT NOT NULL DEFAULT '',
            delivery_time TEXT NOT NULL DEFAULT '',
            estimated_minutes INTEGER,
            status TEXT NOT NULL DEFAULT 'new',
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
        CREATE TABLE IF NOT EXISTS order_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
            product_id INTEGER NOT NULL,
            product_name TEXT NOT NULL,
            quantity INTEGER NOT NULL,
            unit_price REAL NOT NULL,
            details TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS products (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            category TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            price INTEGER NOT NULL DEFAULT 0,
            image TEXT NOT NULL DEFAULT '',
            active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );
    `);
    const insertProduct = database.prepare(
        "INSERT OR IGNORE INTO products (id, name, category, description, price, image) VALUES (?, ?, ?, ?, 0, ?)"
    );
    INITIAL_PRODUCTS.forEach(product => insertProduct.run(
        product.id, product.name, product.category, product.description, product.image
    ));
    const orderColumns = database.prepare("PRAGMA table_info(orders)").all();
    const existingOrderColumns = new Set(orderColumns.map(column => column.name));
    if (!existingOrderColumns.has("order_type")) {
        database.exec("ALTER TABLE orders ADD COLUMN order_type TEXT NOT NULL DEFAULT 'table'");
    }
    if (!existingOrderColumns.has("delivery_phone")) {
        database.exec("ALTER TABLE orders ADD COLUMN delivery_phone TEXT NOT NULL DEFAULT ''");
    }
    if (!existingOrderColumns.has("delivery_address")) {
        database.exec("ALTER TABLE orders ADD COLUMN delivery_address TEXT NOT NULL DEFAULT ''");
    }
    if (!existingOrderColumns.has("delivery_date")) {
        database.exec("ALTER TABLE orders ADD COLUMN delivery_date TEXT NOT NULL DEFAULT ''");
    }
    if (!existingOrderColumns.has("delivery_time")) {
        database.exec("ALTER TABLE orders ADD COLUMN delivery_time TEXT NOT NULL DEFAULT ''");
    }
    if (!existingOrderColumns.has("estimated_minutes")) {
        database.exec("ALTER TABLE orders ADD COLUMN estimated_minutes INTEGER");
    }

    const allowedOrigins = new Set(options.allowedOrigins || (process.env.FRONTEND_ORIGIN || "")
        .split(",").map(origin => origin.trim()).filter(Boolean));
    const sessions = new Map();
    const passwordDigest = createHash("sha256").update(adminPassword).digest();

    function setCors(request, response) {
        const origin = request.headers.origin;
        const host = request.headers.host;
        const protocol = request.socket && request.socket.encrypted ? "https" : "http";
        const sameOrigin = host ? `${protocol}://${host}` : "";
        if (origin && allowedOrigins.size > 0 && !allowedOrigins.has(origin) && origin !== sameOrigin) {
            sendJson(response, 403, { error: "Origem não autorizada." });
            return false;
        }
        if (origin) {
            response.setHeader("Access-Control-Allow-Origin", origin);
            response.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
            response.setHeader("Access-Control-Allow-Headers", "Content-Type");
            response.setHeader("Vary", "Origin");
        }
        return true;
    }

    function requireManager(request, response) {
        const token = getSessionToken(request);
        const expiresAt = sessions.get(token);
        if (!expiresAt || expiresAt <= Date.now()) {
            sessions.delete(token);
            sendJson(response, 401, { error: "Inicie sessão para continuar." });
            return false;
        }
        return true;
    }

    function serveStatic(request, response, pathname) {
        let entry = STATIC_FILES.get(pathname);
        if (!entry && /^\/imagens\/[A-Za-z0-9._-]+$/.test(pathname)) {
            const extension = path.extname(pathname).toLowerCase();
            const contentType = {
                ".png": "image/png",
                ".jpg": "image/jpeg",
                ".jpeg": "image/jpeg"
            }[extension];
            if (contentType) entry = [pathname.slice(1), contentType];
        }
        if (!entry) {
            sendJson(response, 404, { error: "Página não encontrada." });
            return;
        }
        const filePath = path.resolve(ROOT, entry[0]);
        if (!filePath.startsWith(ROOT + path.sep) || !fs.existsSync(filePath)) {
            sendJson(response, 404, { error: "Página não encontrada." });
            return;
        }
        response.writeHead(200, {
            "Content-Type": entry[1],
            "Cache-Control": "no-cache",
            "X-Content-Type-Options": "nosniff"
        });
        fs.createReadStream(filePath).pipe(response);
    }

    const server = http.createServer(async (request, response) => {
        try {
            const url = new URL(request.url, "http://localhost");
            const { pathname } = url;

            if (request.method === "OPTIONS") {
                if (!setCors(request, response)) return;
                response.writeHead(204);
                response.end();
                return;
            }

            if (pathname.startsWith("/api/") && !setCors(request, response)) return;

            if (request.method === "GET" && pathname === "/api/health") {
                sendJson(response, 200, { status: "ok" });
                return;
            }

            if (request.method === "GET" && pathname === "/api/products") {
                const products = database.prepare(
                    "SELECT id, name, category, description, price, image FROM products WHERE active = 1 ORDER BY id"
                ).all();
                sendJson(response, 200, { products });
                return;
            }

            if (request.method === "GET" && pathname === "/api/admin/products") {
                if (!requireManager(request, response)) return;
                const products = database.prepare(
                    "SELECT id, name, category, description, price, image, active FROM products ORDER BY id"
                ).all().map(product => ({ ...product, active: Boolean(product.active) }));
                sendJson(response, 200, {
                    products,
                    categories: [...PRODUCT_CATEGORIES]
                });
                return;
            }

            if (request.method === "POST" && pathname === "/api/admin/login") {
                const body = requiredObject(await readJson(request, 4096), "Dados");
                const submitted = typeof body.password === "string" ? body.password : "";
                const submittedDigest = createHash("sha256").update(submitted).digest();
                if (!timingSafeEqual(passwordDigest, submittedDigest)) {
                    sendJson(response, 401, { error: "Palavra-passe incorrecta." });
                    return;
                }
                const token = randomBytes(32).toString("base64url");
                sessions.set(token, Date.now() + SESSION_TTL_MS);
                const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
                sendJson(response, 200, { authenticated: true }, {
                    "Set-Cookie": `qm_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure}`
                });
                return;
            }

            if (request.method === "POST" && pathname === "/api/admin/logout") {
                const token = getSessionToken(request);
                sessions.delete(token);
                sendJson(response, 200, { authenticated: false }, {
                    "Set-Cookie": "qm_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"
                });
                return;
            }

            const productRoute = request.method === "PATCH" &&
                pathname.match(/^\/api\/admin\/products\/(\d+)$/);
            if (productRoute) {
                if (!requireManager(request, response)) return;
                const productId = Number(productRoute[1]);
                const body = requiredObject(await readJson(request, 8192), "Produto");
                const name = requiredText(body.name, "Nome do produto", 100);
                const category = requiredText(body.category, "Categoria", 50);
                const description = requiredText(body.description, "Descrição", 500, true);
                const price = Number(body.price);
                if (!PRODUCT_CATEGORIES.has(category)) {
                    throw new HttpError(400, "Categoria inválida.");
                }
                if (!Number.isSafeInteger(price) || price < 0 || price > 10000000) {
                    throw new HttpError(400, "Preço inválido.");
                }
                if (typeof body.active !== "boolean") {
                    throw new HttpError(400, "Disponibilidade inválida.");
                }
                const result = database.prepare(
                    "UPDATE products SET name = ?, category = ?, description = ?, price = ?, active = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
                ).run(name, category, description, price, body.active ? 1 : 0, productId);
                if (result.changes === 0) {
                    throw new HttpError(404, "Produto não encontrado.");
                }
                sendJson(response, 200, {
                    id: productId,
                    name,
                    category,
                    description,
                    price,
                    active: body.active
                });
                return;
            }

            if (request.method === "POST" && pathname === "/api/orders") {
                const body = requiredObject(await readJson(request), "Pedido");
                const orderType = body.orderType || "table";
                if (!["table", "delivery-dishes", "delivery-buffet"].includes(orderType)) {
                    throw new HttpError(400, "Tipo de pedido inválido.");
                }
                let tableNumber = "";
                let deliveryPhone = "";
                let deliveryAddress = "";
                let deliveryDate = "";
                let deliveryTime = "";
                if (orderType === "table") {
                    tableNumber = requiredText(body.table, "Mesa", 20);
                    if (!/^[A-Za-z0-9À-ÿ][A-Za-z0-9À-ÿ._-]{0,19}$/.test(tableNumber)) {
                        throw new HttpError(400, "Mesa inválida.");
                    }
                } else {
                    tableNumber = "Entrega";
                    deliveryPhone = requiredText(body.deliveryPhone, "Telefone", 40);
                    deliveryAddress = requiredText(body.deliveryAddress, "Morada", 300);
                    deliveryDate = requiredText(body.deliveryDate, "Data de entrega", 10);
                    deliveryTime = requiredText(body.deliveryTime, "Hora de entrega", 10);
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate) ||
                        !/^([01]\d|2[0-3]):[0-5]\d$/.test(deliveryTime)) {
                        throw new HttpError(400, "Data ou hora de entrega inválida.");
                    }
                }
                const customerName = requiredText(body.customer || "", "Nome", 80, true);
                if (orderType !== "table" && !customerName) {
                    throw new HttpError(400, "Nome inválido.");
                }
                const notes = requiredText(body.notes || "", "Observações", 500, true);
                if (orderType === "delivery-buffet" && notes.length < 10) {
                    throw new HttpError(400, "Indique os detalhes do buffet com pelo menos 10 caracteres.");
                }
                if (!Array.isArray(body.items) || body.items.length > 30 ||
                    (orderType !== "delivery-buffet" && body.items.length < 1)) {
                    throw new HttpError(400, "O pedido deve conter entre 1 e 30 produtos.");
                }
                const items = body.items.map(item => {
                    item = requiredObject(item, "Produto");
                    const { productId, quantity } = item;
                    if (!Number.isInteger(productId) || productId < 1 ||
                        !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
                        throw new HttpError(400, "Um produto do pedido contém dados inválidos.");
                    }
                    const product = database.prepare(
                        "SELECT name, price FROM products WHERE id = ? AND active = 1"
                    ).get(productId);
                    if (!product) {
                        throw new HttpError(400, "Um produto do pedido já não está disponível.");
                    }
                    return {
                        productId,
                        name: product.name,
                        quantity,
                        unitPrice: product.price,
                        details: requiredText(item.details || "", "Detalhes", 300, true)
                    };
                });

                database.exec("BEGIN IMMEDIATE");
                try {
                    const orderResult = database.prepare(
                        "INSERT INTO orders (table_number, customer_name, notes, order_type, delivery_phone, delivery_address, delivery_date, delivery_time) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
                    ).run(tableNumber, customerName, notes, orderType, deliveryPhone, deliveryAddress, deliveryDate, deliveryTime);
                    const orderId = Number(orderResult.lastInsertRowid);
                    const insertItem = database.prepare(
                        "INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price, details) VALUES (?, ?, ?, ?, ?, ?)"
                    );
                    items.forEach(item => insertItem.run(
                        orderId, item.productId, item.name, item.quantity, item.unitPrice, item.details
                    ));
                    database.exec("COMMIT");
                    sendJson(response, 201, { id: orderId, status: "new" });
                } catch (error) {
                    database.exec("ROLLBACK");
                    throw error;
                }
                return;
            }

            if (request.method === "GET" && pathname === "/api/admin/orders") {
                if (!requireManager(request, response)) return;
                const filter = url.searchParams.get("status");
                const typeFilter = url.searchParams.get("type");
                if (filter && !ORDER_STATUSES.has(filter)) {
                    throw new HttpError(400, "Estado inválido.");
                }
                if (typeFilter && !ORDER_TYPES.has(typeFilter)) {
                    throw new HttpError(400, "Tipo de pedido inválido.");
                }
                let orders;
                if (filter && typeFilter) {
                    orders = database.prepare(
                        "SELECT * FROM orders WHERE status = ? AND order_type = ? ORDER BY CASE WHEN status = 'new' THEN 0 ELSE 1 END, created_at DESC"
                    ).all(filter, typeFilter);
                } else if (filter) {
                    orders = database.prepare(
                        "SELECT * FROM orders WHERE status = ? ORDER BY CASE WHEN status = 'new' THEN 0 ELSE 1 END, created_at DESC"
                    ).all(filter);
                } else if (typeFilter) {
                    orders = database.prepare(
                        "SELECT * FROM orders WHERE order_type = ? ORDER BY CASE WHEN status = 'new' THEN 0 ELSE 1 END, created_at DESC"
                    ).all(typeFilter);
                } else {
                    orders = database.prepare(
                        "SELECT * FROM orders ORDER BY CASE WHEN status = 'new' THEN 0 ELSE 1 END, created_at DESC"
                    ).all();
                }
                const getItems = database.prepare(
                    "SELECT product_id AS productId, product_name AS name, quantity, unit_price AS unitPrice, details FROM order_items WHERE order_id = ? ORDER BY id"
                );
                sendJson(response, 200, {
                    orders: orders.map(order => {
                        const items = getItems.all(order.id);
                        return {
                            id: order.id,
                            table: order.table_number,
                            customer: order.customer_name,
                            notes: order.notes,
                            orderType: order.order_type,
                            deliveryPhone: order.delivery_phone,
                            deliveryAddress: order.delivery_address,
                            deliveryDate: order.delivery_date,
                            deliveryTime: order.delivery_time,
                            estimatedMinutes: order.estimated_minutes,
                            status: order.status,
                            statusLabel: STATUS_LABELS[order.status],
                            createdAt: order.created_at,
                            updatedAt: order.updated_at,
                            total: items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0),
                            items
                        };
                    })
                });
                return;
            }

            const statusRoute = request.method === "PATCH" && pathname.match(/^\/api\/admin\/orders\/(\d+)\/status$/);
            if (statusRoute) {
                if (!requireManager(request, response)) return;
                const orderId = Number(statusRoute[1]);
                const body = requiredObject(await readJson(request, 4096), "Dados");
                if (!ORDER_STATUSES.has(body.status)) {
                    throw new HttpError(400, "Estado inválido.");
                }
                let estimatedMinutes = null;
                if (body.estimatedMinutes !== undefined && body.estimatedMinutes !== null && body.estimatedMinutes !== "") {
                    estimatedMinutes = Number(body.estimatedMinutes);
                    if (!Number.isInteger(estimatedMinutes) || estimatedMinutes < 1 || estimatedMinutes > 240) {
                        throw new HttpError(400, "Tempo estimado inválido.");
                    }
                }
                const result = database.prepare(
                    "UPDATE orders SET status = ?, estimated_minutes = COALESCE(?, estimated_minutes), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?"
                ).run(body.status, estimatedMinutes, orderId);
                if (result.changes === 0) {
                    throw new HttpError(404, "Pedido não encontrado.");
                }
                sendJson(response, 200, {
                    id: orderId,
                    status: body.status,
                    statusLabel: STATUS_LABELS[body.status],
                    estimatedMinutes
                });
                return;
            }

            if (request.method === "GET") {
                serveStatic(request, response, pathname);
                return;
            }

            sendJson(response, 404, { error: "Rota não encontrada." });
        } catch (error) {
            if (response.headersSent || response.destroyed) return;
            if (error instanceof HttpError) {
                sendJson(response, error.status, { error: error.message });
                return;
            }
            console.error(error);
            sendJson(response, 500, { error: "Ocorreu um erro interno. Tente novamente." });
        }
    });

    server.on("close", () => database.close());
    return server;
}

module.exports = { createApp };
