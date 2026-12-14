const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { after, before, test } = require("node:test");
const { createApp } = require("../server/app");

let server;
let baseUrl;
let temporaryDirectory;

before(async () => {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "qmichela-orders-"));
    server = createApp({
        adminPassword: "test-password-123",
        databasePath: path.join(temporaryDirectory, "orders.sqlite"),
        allowedOrigins: ["https://frontend.example"]
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
});

test("manager login accepts its HTTPS origin behind a proxy", async () => {
    const origin = `https://${new URL(baseUrl).host}`;
    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Origin: origin,
            "X-Forwarded-Proto": "https"
        },
        body: JSON.stringify({ password: "test-password-123" })
    });
    assert.equal(login.status, 200);
});

test("mesa orders are stored and can be managed after login", async () => {
    const submitted = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            table: "4",
            customer: "Ana",
            notes: "Sem picante",
            items: [{ productId: 1, name: "Nome manipulado", quantity: 2, unitPrice: 300, details: "" }]
        })
    });
    assert.equal(submitted.status, 201);
    const created = await submitted.json();
    assert.equal(created.status, "new");

    const denied = await fetch(`${baseUrl}/api/admin/orders`);
    assert.equal(denied.status, 401);

    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "test-password-123" })
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];

    const listed = await fetch(`${baseUrl}/api/admin/orders`, { headers: { Cookie: cookie } });
    assert.equal(listed.status, 200);
    const { orders } = await listed.json();
    assert.equal(orders.length, 1);
    assert.equal(orders[0].table, "4");
    assert.equal(orders[0].items[0].quantity, 2);
    assert.equal(orders[0].items[0].name, "Prato do dia");
    assert.equal(orders[0].items[0].unitPrice, 0);
    assert.equal(orders[0].total, 0);

    const updated = await fetch(`${baseUrl}/api/admin/orders/${created.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ status: "preparing" })
    });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).status, "preparing");

    const accepted = await fetch(`${baseUrl}/api/admin/orders/${created.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ status: "accepted", estimatedMinutes: 30 })
    });
    const acceptedResult = await accepted.json();
    assert.equal(acceptedResult.status, "accepted");
    assert.equal(acceptedResult.estimatedMinutes, 30);

    const rejected = await fetch(`${baseUrl}/api/admin/orders/${created.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ status: "cancelled" })
    });
    assert.equal((await rejected.json()).status, "cancelled");
});

test("public menu returns stable products with prices awaiting confirmation", async () => {
    const response = await fetch(`${baseUrl}/api/products`);
    assert.equal(response.status, 200);
    const { products } = await response.json();
    assert.equal(products.length, 11);
    assert.deepEqual(products[0], {
        id: 1,
        name: "Prato do dia",
        category: "Prato do dia",
        description: "Consulte a opção e os acompanhamentos disponíveis.",
        price: 0,
        image: "imagens/pratodoDIa.png"
    });
});

test("table orders without a valid mesa are rejected", async () => {
    const response = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ table: "", items: [] })
    });
    assert.equal(response.status, 400);
});

test("new orders appear before more recent orders already in progress", async () => {
    const newOrderResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            table: "1",
            items: [{ productId: 1, name: "Prato do dia", quantity: 1, unitPrice: 300, details: "" }]
        })
    });
    const newOrder = await newOrderResponse.json();
    await new Promise(resolve => setTimeout(resolve, 25));

    const acceptedOrderResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            table: "2",
            items: [{ productId: 1, name: "Prato do dia", quantity: 1, unitPrice: 300, details: "" }]
        })
    });
    const acceptedOrder = await acceptedOrderResponse.json();

    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "test-password-123" })
    });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const updated = await fetch(`${baseUrl}/api/admin/orders/${acceptedOrder.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ status: "accepted" })
    });
    assert.equal(updated.status, 200);

    const listed = await fetch(`${baseUrl}/api/admin/orders`, { headers: { Cookie: cookie } });
    const { orders } = await listed.json();
    assert.equal(orders[0].id, newOrder.id);
});

test("dish delivery orders are stored and identified separately", async () => {
    const submitted = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            orderType: "delivery-dishes",
            customer: "João",
            deliveryPhone: "258841234567",
            deliveryAddress: "Bairro Central, Rua 5",
            deliveryDate: "2026-12-20",
            deliveryTime: "18:30",
            notes: "Entregar após as 18h",
            items: [{ productId: 3, name: "Prato para entrega", quantity: 1, unitPrice: 450, details: "Sem picante" }]
        })
    });
    assert.equal(submitted.status, 201);
    const created = await submitted.json();

    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "test-password-123" })
    });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const listed = await fetch(`${baseUrl}/api/admin/orders`, { headers: { Cookie: cookie } });
    const { orders } = await listed.json();
    const delivery = orders.find(order => order.id === created.id);
    assert.equal(delivery.orderType, "delivery-dishes");
    assert.equal(delivery.table, "Entrega");
    assert.equal(delivery.customer, "João");
    assert.equal(delivery.deliveryPhone, "258841234567");
    assert.equal(delivery.deliveryAddress, "Bairro Central, Rua 5");
    assert.equal(delivery.deliveryDate, "2026-12-20");
    assert.equal(delivery.deliveryTime, "18:30");
});

test("buffet requests are stored without predefined menu items", async () => {
    const submitted = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            orderType: "delivery-buffet",
            customer: "Maria",
            deliveryPhone: "258849876543",
            deliveryAddress: "Matola, Bairro A",
            deliveryDate: "2026-12-20",
            deliveryTime: "19:00",
            notes: "Buffet de casamento para 80 pessoas no dia 20 de dezembro",
            items: []
        })
    });
    assert.equal(submitted.status, 201);
    const created = await submitted.json();

    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "test-password-123" })
    });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const listed = await fetch(`${baseUrl}/api/admin/orders`, { headers: { Cookie: cookie } });
    const { orders } = await listed.json();
    const buffet = orders.find(order => order.id === created.id);
    assert.equal(buffet.orderType, "delivery-buffet");
    assert.equal(buffet.table, "Entrega");
    assert.equal(buffet.customer, "Maria");
    assert.equal(buffet.items.length, 0);
    assert.match(buffet.notes, /casamento/);

    const filtered = await fetch(
        `${baseUrl}/api/admin/orders?type=delivery-buffet`,
        { headers: { Cookie: cookie } }
    );
    assert.equal(filtered.status, 200);
    const filteredOrders = (await filtered.json()).orders;
    assert.ok(filteredOrders.every(order => order.orderType === "delivery-buffet"));

    const combined = await fetch(
        `${baseUrl}/api/admin/orders?type=delivery-buffet&status=new`,
        { headers: { Cookie: cookie } }
    );
    assert.equal(combined.status, 200);
    const combinedOrders = (await combined.json()).orders;
    assert.ok(combinedOrders.every(order =>
        order.orderType === "delivery-buffet" && order.status === "new"
    ));
});

test("malformed order products are rejected without creating an order", async () => {
    const response = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ table: "2", items: [null] })
    });
    assert.equal(response.status, 400);
});

test("manager page is served by the order system", async () => {
    const response = await fetch(`${baseUrl}/manager`);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Sistema do Gerente/);
});

test("menu font files are served by the order system", async () => {
    const fonts = [
        ["/css/fonts/romance-delighter.ttf", "font/ttf"],
        ["/css/fonts/romance-delighter-bold.ttf", "font/ttf"],
        ["/css/fonts/western-choice.otf", "font/otf"],
        ["/css/fonts/create-your-lifestyle.ttf", "font/ttf"],
        ["/css/fonts/stardust-christmas.ttf", "font/ttf"],
        ["/css/fonts/paint-brush-script.woff2", "font/woff2"]
    ];

    for (const [pathname, contentType] of fonts) {
        const response = await fetch(`${baseUrl}${pathname}`);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("content-type"), contentType);
        assert.ok((await response.arrayBuffer()).byteLength > 0);
    }
});

test("manager can edit current products and control their availability", async () => {
    const denied = await fetch(`${baseUrl}/api/admin/products`);
    assert.equal(denied.status, 401);

    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "test-password-123" })
    });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const changes = {
        name: "Panquecas especiais",
        category: "Sobremesas",
        description: "Panquecas feitas na hora.",
        price: 450,
        active: true
    };
    const updated = await fetch(`${baseUrl}/api/admin/products/11`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify(changes)
    });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).price, 450);

    const menuResponse = await fetch(`${baseUrl}/api/products`);
    const { products } = await menuResponse.json();
    assert.deepEqual(products.find(product => product.id === 11), {
        id: 11,
        name: changes.name,
        category: changes.category,
        description: changes.description,
        price: changes.price,
        image: "imagens/panquecas.png"
    });

    const orderResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            table: "11",
            items: [{ productId: 11, name: "Preço falso", quantity: 1, unitPrice: 1, details: "" }]
        })
    });
    assert.equal(orderResponse.status, 201);
    const { id: orderId } = await orderResponse.json();
    const ordersResponse = await fetch(`${baseUrl}/api/admin/orders`, { headers: { Cookie: cookie } });
    const orders = (await ordersResponse.json()).orders;
    const orderItem = orders.find(order => order.id === orderId).items[0];
    assert.equal(orderItem.name, changes.name);
    assert.equal(orderItem.unitPrice, changes.price);

    const deactivated = await fetch(`${baseUrl}/api/admin/products/11`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ ...changes, active: false })
    });
    assert.equal(deactivated.status, 200);
    const refreshedMenu = await fetch(`${baseUrl}/api/products`);
    const refreshedProducts = (await refreshedMenu.json()).products;
    assert.equal(refreshedProducts.some(product => product.id === 11), false);

    const unavailableOrder = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            table: "12",
            items: [{ productId: 11, name: changes.name, quantity: 1, unitPrice: changes.price, details: "" }]
        })
    });
    assert.equal(unavailableOrder.status, 400);
});

test("manager can create and remove products", async () => {
    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "test-password-123" })
    });
    const cookie = login.headers.get("set-cookie").split(";")[0];

    const created = await fetch(`${baseUrl}/api/admin/products`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
            name: "Sopa Michela",
            category: "Entradas",
            description: "Sopa preparada na hora.",
            price: 250,
            image: "imagens/sopa-michela.jpg",
            active: true
        })
    });
    assert.equal(created.status, 201);
    const product = await created.json();

    const menuResponse = await fetch(`${baseUrl}/api/products`);
    const menu = await menuResponse.json();
    assert.ok(menu.products.some(item => item.id === product.id && item.name === "Sopa Michela"));

    const uploaded = await fetch(`${baseUrl}/api/admin/products/${product.id}/image`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
            dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
        })
    });
    assert.equal(uploaded.status, 200);
    const uploadResult = await uploaded.json();
    assert.match(uploadResult.image, /^imagens\/produto-\d+-[a-f0-9]+\.png$/);
    const imageResponse = await fetch(`${baseUrl}/${uploadResult.image}`);
    assert.equal(imageResponse.status, 200);
    assert.equal(imageResponse.headers.get("content-type"), "image/png");

    const removed = await fetch(`${baseUrl}/api/admin/products/${product.id}`, {
        method: "DELETE",
        headers: { Cookie: cookie }
    });
    assert.equal(removed.status, 200);

    const refreshedMenu = await fetch(`${baseUrl}/api/products`);
    const refreshed = await refreshedMenu.json();
    assert.equal(refreshed.products.some(item => item.id === product.id), false);
});

test("manager can read daily report and export CSV", async () => {
    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "test-password-123" })
    });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const orderResponse = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            table: "20",
            items: [{ productId: 1, name: "Manipulado", quantity: 2, unitPrice: 999, details: "" }]
        })
    });
    assert.equal(orderResponse.status, 201);
    const order = await orderResponse.json();
    await fetch(`${baseUrl}/api/admin/orders/${order.id}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ status: "completed" })
    });

    const reportResponse = await fetch(`${baseUrl}/api/admin/report`, {
        headers: { Cookie: cookie }
    });
    assert.equal(reportResponse.status, 200);
    const report = await reportResponse.json();
    assert.ok(report.orderCount >= 1);
    assert.ok(report.completedCount >= 1);
    assert.equal(report.sales, 0);
    assert.ok(report.daily.length >= 1);

    const csvResponse = await fetch(`${baseUrl}/api/admin/report?format=csv`, {
        headers: { Cookie: cookie }
    });
    assert.equal(csvResponse.status, 200);
    assert.match(csvResponse.headers.get("content-type"), /^text\/csv/);
    assert.match(await csvResponse.text(), /Data.*Pedidos.*Concluidos.*Vendas/);
});

test("limited stock is enforced and removed when exhausted", async () => {
    const login = await fetch(`${baseUrl}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: "test-password-123" })
    });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const current = await fetch(`${baseUrl}/api/products`).then(response => response.json());
    const product = current.products.find(item => item.id === 1);
    const updated = await fetch(`${baseUrl}/api/admin/products/1`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({
            name: product.name,
            category: product.category,
            description: product.description,
            price: product.price,
            image: product.image,
            active: true,
            stockQuantity: 2
        })
    });
    assert.equal(updated.status, 200);

    const accepted = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            table: "21",
            items: [{ productId: 1, name: "Falso", quantity: 2, unitPrice: 999, details: "" }]
        })
    });
    assert.equal(accepted.status, 201);

    const exhausted = await fetch(`${baseUrl}/api/products`).then(response => response.json());
    assert.equal(exhausted.products.some(item => item.id === 1), false);

    const rejected = await fetch(`${baseUrl}/api/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            table: "22",
            items: [{ productId: 1, name: "Falso", quantity: 1, unitPrice: 999, details: "" }]
        })
    });
    assert.equal(rejected.status, 400);
});
