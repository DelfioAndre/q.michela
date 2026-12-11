const STATUS_OPTIONS = [
    ["new", "Novo"],
    ["accepted", "Aceite"],
    ["preparing", "Em preparação"],
    ["ready", "Pronto"],
    ["completed", "Concluído"],
    ["cancelled", "Cancelado"]
];
const NEXT_STATUS_ACTIONS = {
    accepted: ["preparing", "Iniciar preparação"],
    preparing: ["ready", "Marcar como pronto"],
    ready: ["completed", "Concluir pedido"]
};
const PRODUCT_CATEGORIES = [
    "Prato do dia", "Petiscos", "Entradas", "Mariscos", "Refeições",
    "Salgados", "Bebidas", "Coquetéis", "Sobremesas"
];
const $ = id => document.getElementById(id);
let refreshTimer;
let incomingAlertTimer;
let knownOrderIds;
let refreshingOrders = false;

async function request(url, options = {}) {
    const response = await fetch(url, {
        ...options,
        headers: { "Content-Type": "application/json", ...options.headers }
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Não foi possível concluir a operação.");
    return payload;
}

function showMessage(text, isError = false) {
    $("message").textContent = text;
    $("message").classList.toggle("error", isError);
}

function setAuthenticated(authenticated) {
    $("loginPanel").hidden = authenticated;
    $("managerNav").hidden = !authenticated;
    $("ordersPanel").hidden = true;
    $("menuPanel").hidden = true;
    $("logout").hidden = !authenticated;
    if (authenticated) {
        updateNotificationControl();
        showManagerPanel("orders");
        clearInterval(refreshTimer);
        refreshTimer = setInterval(refreshOrders, 5000);
    } else {
        clearInterval(refreshTimer);
        knownOrderIds = undefined;
        clearTimeout(incomingAlertTimer);
        $("incomingAlert").hidden = true;
    }
}

function showManagerPanel(panel) {
    const showOrders = panel === "orders";
    $("ordersPanel").hidden = !showOrders;
    $("menuPanel").hidden = showOrders;
    $("ordersTab").setAttribute("aria-selected", String(showOrders));
    $("menuTab").setAttribute("aria-selected", String(!showOrders));
    if (showOrders) refreshOrders();
    else refreshProducts();
}

function updateNotificationControl() {
    const button = $("enableNotifications");
    if (!("Notification" in window)) {
        button.hidden = true;
        return;
    }

    button.hidden = false;
    if (Notification.permission === "granted") {
        button.textContent = "Notificações ativadas";
        button.disabled = true;
    } else if (Notification.permission === "denied") {
        button.textContent = "Notificações bloqueadas";
        button.disabled = true;
        button.title = "Permita notificações nas definições do navegador.";
    } else {
        button.textContent = "Ativar notificações";
        button.disabled = false;
        button.removeAttribute("title");
    }
}

function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function renderOrder(order) {
    const card = makeElement("article", "order-card");
    const heading = makeElement("div", "order-top");
    const titleText = order.orderType === "delivery-dishes"
        ? `Pedido #${order.id} — Entrega de pratos`
        : order.orderType === "delivery-buffet"
            ? `Pedido #${order.id} — Orçamento de buffet`
            : `Pedido #${order.id} — Mesa ${order.table}`;
    const title = makeElement("h3", "", titleText);
    const status = makeElement("span", `status status-${order.status}`, order.statusLabel);
    heading.append(title, status);
    card.append(heading);

    const meta = makeElement("p", "order-meta", new Date(order.createdAt).toLocaleString("pt-MZ"));
    card.append(meta);
    if (order.customer) card.append(makeElement("p", "order-detail", `Cliente: ${order.customer}`));
    if (order.orderType === "delivery-dishes" || order.orderType === "delivery-buffet") {
        if (order.deliveryPhone) card.append(makeElement("p", "order-detail", `Telefone: ${order.deliveryPhone}`));
        if (order.deliveryAddress) card.append(makeElement("p", "order-detail", `Morada: ${order.deliveryAddress}`));
        if (order.deliveryDate) card.append(makeElement("p", "order-detail", `Data pretendida: ${order.deliveryDate}`));
        if (order.deliveryTime) card.append(makeElement("p", "order-detail", `Hora pretendida: ${order.deliveryTime}`));
    }
    if (order.estimatedMinutes) {
        card.append(makeElement("p", "order-detail", `Tempo estimado: ${order.estimatedMinutes} minutos`));
    }

    const list = makeElement("ul", "item-list");
    order.items.forEach(item => {
        const details = item.details ? ` — ${item.details}` : "";
        list.append(makeElement("li", "", `${item.quantity} × ${item.name}${details}`));
    });
    if (order.orderType !== "delivery-buffet") {
        card.append(list);
        const hasUnpricedItems = order.items.some(item => !item.unitPrice);
        const total = hasUnpricedItems
            ? "A confirmar"
            : Number(order.total).toLocaleString("pt-MZ") + " MT";
        card.append(makeElement("p", "order-total", `Total estimado: ${total}`));
    } else {
        card.append(makeElement("p", "order-notes", "Solicitação sem produtos predefinidos."));
    }
    if (order.notes) card.append(makeElement("p", "order-notes", `Observações: ${order.notes}`));

    const controls = makeElement("div", "order-controls");
    const label = makeElement("label", "status-control", "Actualizar estado");
    const select = document.createElement("select");
    select.setAttribute("aria-label", `Estado do pedido ${order.id}`);
    STATUS_OPTIONS.forEach(([value, name]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = name;
        option.selected = value === order.status;
        select.append(option);
    });
    label.append(select);
    const timeLabel = makeElement("label", "status-control", "Tempo estimado (minutos)");
    const timeInput = document.createElement("input");
    timeInput.type = "number";
    timeInput.min = "1";
    timeInput.max = "240";
    timeInput.step = "1";
    timeInput.value = order.estimatedMinutes || "";
    timeInput.placeholder = "Ex.: 30";
    timeInput.setAttribute("aria-label", `Tempo estimado do pedido ${order.id}`);
    timeLabel.append(timeInput);
    if (order.status === "new") {
        const accept = makeElement("button", "button primary", "Aceitar");
        accept.type = "button";
        accept.addEventListener("click", async () => {
            accept.disabled = true;
            reject.disabled = true;
            try {
                await request(`/api/admin/orders/${order.id}/status`, {
                    method: "PATCH",
                    body: JSON.stringify({ status: "accepted", estimatedMinutes: timeInput.value })
                });
                showMessage(`Pedido #${order.id} aceite.`);
                await refreshOrders();
            } catch (error) {
                showMessage(error.message, true);
                accept.disabled = false;
                reject.disabled = false;
            }
        });
        const reject = makeElement("button", "button reject", "Rejeitar");
        reject.type = "button";
        reject.addEventListener("click", async () => {
            accept.disabled = true;
            reject.disabled = true;
            try {
                await request(`/api/admin/orders/${order.id}/status`, {
                    method: "PATCH",
                    body: JSON.stringify({ status: "cancelled", estimatedMinutes: timeInput.value })
                });
                showMessage(`Pedido #${order.id} rejeitado.`);
                await refreshOrders();
            } catch (error) {
                showMessage(error.message, true);
                accept.disabled = false;
                reject.disabled = false;
            }
        });
        controls.append(accept, reject);
    }
    const nextAction = NEXT_STATUS_ACTIONS[order.status];
    if (nextAction) {
        const [nextStatus, actionLabel] = nextAction;
        const advance = makeElement("button", "button primary", actionLabel);
        advance.type = "button";
        advance.addEventListener("click", async () => {
            advance.disabled = true;
            try {
                await request(`/api/admin/orders/${order.id}/status`, {
                    method: "PATCH",
                    body: JSON.stringify({ status: nextStatus, estimatedMinutes: timeInput.value })
                });
                showMessage(`Pedido #${order.id} actualizado: ${actionLabel.toLocaleLowerCase("pt")}.`);
                await refreshOrders();
            } catch (error) {
                showMessage(error.message, true);
                advance.disabled = false;
            }
        });
        controls.append(advance);
    }
    const save = makeElement("button", "button primary", "Guardar");
    save.type = "button";
    save.addEventListener("click", async () => {
        save.disabled = true;
        try {
            await request(`/api/admin/orders/${order.id}/status`, {
                method: "PATCH",
                body: JSON.stringify({ status: select.value, estimatedMinutes: timeInput.value })
            });
            showMessage(`Estado do pedido #${order.id} actualizado.`);
            await refreshOrders();
        } catch (error) {
            showMessage(error.message, true);
            save.disabled = false;
        }
    });
    controls.append(label, timeLabel, save);
    card.append(controls);
    return card;
}

function makeProductField(labelText, control, className = "") {
    const label = makeElement("label", className, labelText);
    label.append(control);
    return label;
}

function renderProduct(product, categories) {
    const card = makeElement("form", "product-card");
    const title = makeElement("h3", "", product.name);
    const fields = makeElement("div", "product-fields");
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.maxLength = 100;
    nameInput.required = true;
    nameInput.value = product.name;
    fields.append(makeProductField("Nome", nameInput));

    const categorySelect = document.createElement("select");
    categories.forEach(category => {
        const option = document.createElement("option");
        option.value = category;
        option.textContent = category;
        option.selected = product.category === category;
        categorySelect.append(option);
    });
    fields.append(makeProductField("Categoria", categorySelect));

    const priceInput = document.createElement("input");
    priceInput.type = "number";
    priceInput.min = "0";
    priceInput.max = "10000000";
    priceInput.step = "1";
    priceInput.required = true;
    priceInput.value = product.price;
    fields.append(makeProductField("Preço (MT)", priceInput));

    const descriptionInput = document.createElement("textarea");
    descriptionInput.maxLength = 500;
    descriptionInput.value = product.description;
    fields.append(makeProductField("Descrição", descriptionInput, "product-field description"));

    const availability = makeElement("label", "product-availability");
    const activeInput = document.createElement("input");
    activeInput.type = "checkbox";
    activeInput.checked = product.active;
    availability.append(activeInput, document.createTextNode("Disponível no menu"));

    const save = makeElement("button", "button primary", "Guardar alterações");
    save.type = "submit";
    card.append(title, fields, availability, save);
    card.addEventListener("submit", async event => {
        event.preventDefault();
        save.disabled = true;
        try {
            await request(`/api/admin/products/${product.id}`, {
                method: "PATCH",
                body: JSON.stringify({
                    name: nameInput.value,
                    category: categorySelect.value,
                    description: descriptionInput.value,
                    price: Number(priceInput.value),
                    active: activeInput.checked
                })
            });
            showMessage(`Produto "${nameInput.value}" actualizado.`);
            await refreshProducts();
        } catch (error) {
            showMessage(error.message, true);
            save.disabled = false;
        }
    });
    return card;
}

async function refreshProducts() {
    try {
        const { products, categories } = await request("/api/admin/products");
        const container = $("menuProducts");
        container.replaceChildren();
        products.forEach(product => container.append(renderProduct(product, categories)));
        if (!products.length) {
            container.append(makeElement("p", "empty", "Ainda não há produtos no menu."));
        }
    } catch (error) {
        showMessage(error.message, true);
        if (error.message.includes("Inicie sessão")) setAuthenticated(false);
    }
}

function showIncomingOrders(orders) {
    if (!orders.length) return;

    const labels = orders.map(order => {
        if (order.orderType === "delivery-dishes") return `#${order.id} — Entrega de pratos`;
        if (order.orderType === "delivery-buffet") return `#${order.id} — Orçamento de buffet`;
        return `#${order.id} — Mesa ${order.table}`;
    });
    const alert = $("incomingAlert");
    alert.textContent = orders.length === 1
        ? `Novo pedido recebido: ${labels[0]}`
        : `${orders.length} novos pedidos recebidos: ${labels.join("; ")}`;
    alert.hidden = false;
    clearTimeout(incomingAlertTimer);
    incomingAlertTimer = setTimeout(() => {
        alert.hidden = true;
    }, 12000);

    if (document.hidden && "Notification" in window && Notification.permission === "granted") {
        orders.forEach(order => {
            const notification = new Notification(`Novo pedido #${order.id}`, {
                body: order.orderType === "table"
                    ? `Mesa ${order.table}`
                    : order.orderType === "delivery-buffet"
                        ? "Novo pedido de orçamento de buffet"
                        : "Nova entrega de pratos"
            });
            notification.onclick = () => {
                window.focus();
                notification.close();
            };
        });
    }
}

async function refreshOrders() {
    if (refreshingOrders) return;
    refreshingOrders = true;
    try {
        const statusFilter = $("statusFilter").value;
        const typeFilter = $("typeFilter").value;
        const params = new URLSearchParams();
        if (statusFilter) params.set("status", statusFilter);
        if (typeFilter) params.set("type", typeFilter);
        const query = params.size ? `?${params.toString()}` : "";
        const [{ orders }, allResult] = await Promise.all([
            request(`/api/admin/orders${query}`),
            request("/api/admin/orders")
        ]);
        if (knownOrderIds === undefined) {
            knownOrderIds = new Set(allResult.orders.map(order => order.id));
        } else {
            const incomingOrders = allResult.orders.filter(order => !knownOrderIds.has(order.id));
            allResult.orders.forEach(order => knownOrderIds.add(order.id));
            showIncomingOrders(incomingOrders);
        }
        const container = $("orders");
        container.replaceChildren();
        if (!orders.length) {
            container.append(makeElement("p", "empty", "Ainda não há pedidos neste estado."));
        } else {
            orders.forEach(order => container.append(renderOrder(order)));
        }
        const newOrders = allResult.orders.filter(order => order.status === "new").length;
        const badge = $("newOrdersBadge");
        badge.hidden = newOrders === 0;
        badge.textContent = `${newOrders} novo${newOrders === 1 ? "" : "s"}`;
        document.title = newOrders
            ? `(${newOrders}) Sistema do Gerente | Quinta Michela`
            : "Sistema do Gerente | Quinta Michela";
        $("lastUpdated").textContent = `Actualizado às ${new Date().toLocaleTimeString("pt-MZ")}`;
    } catch (error) {
        showMessage(error.message, true);
        if (error.message.includes("Inicie sessão")) setAuthenticated(false);
    } finally {
        refreshingOrders = false;
    }
}

$("loginForm").addEventListener("submit", async event => {
    event.preventDefault();
    const button = $("loginForm").querySelector("button");
    button.disabled = true;
    try {
        await request("/api/admin/login", {
            method: "POST",
            body: JSON.stringify({ password: $("password").value })
        });
        $("password").value = "";
        showMessage("");
        setAuthenticated(true);
    } catch (error) {
        showMessage(error.message, true);
    } finally {
        button.disabled = false;
    }
});

$("logout").addEventListener("click", async () => {
    try {
        await request("/api/admin/logout", { method: "POST", body: "{}" });
        showMessage("Sessão terminada.");
        setAuthenticated(false);
    } catch (error) {
        showMessage(error.message, true);
    }
});

$("enableNotifications").addEventListener("click", async () => {
    try {
        await Notification.requestPermission();
        updateNotificationControl();
        if (Notification.permission === "granted") {
            showMessage("Notificações ativadas. Serão mostradas quando o painel estiver em segundo plano.");
        } else if (Notification.permission === "denied") {
            showMessage("Notificações bloqueadas. Pode permiti-las nas definições do navegador.", true);
        } else {
            showMessage("A autorização para notificações não foi concedida.");
        }
    } catch (error) {
        showMessage(`Não foi possível ativar as notificações: ${error.message}`, true);
    }
});

$("ordersTab").addEventListener("click", () => showManagerPanel("orders"));
$("menuTab").addEventListener("click", () => showManagerPanel("menu"));
$("statusFilter").addEventListener("change", refreshOrders);
$("typeFilter").addEventListener("change", refreshOrders);
request("/api/admin/orders")
    .then(() => setAuthenticated(true))
    .catch(() => setAuthenticated(false));
