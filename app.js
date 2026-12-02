(() => {
  const app = document.getElementById("app");
  const config = window.SANTA_CONFIG || {};
  const API_ACTION = "secret-santa";
  const MAX_WISHLIST = 4000;
  let roomCode = new URLSearchParams(window.location.search).get("room");
  roomCode = roomCode ? roomCode.trim().toUpperCase() : "";
  let currentState = null;
  let currentAdminState = null;
  let currentTokens = null;
  let noticeText = "";
  let noticeType = "";

  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);

  const isConfigured = () => Boolean(
    config.supabaseUrl &&
    config.supabasePublishableKey &&
    !config.supabaseUrl.includes("YOUR_PROJECT") &&
    !config.supabasePublishableKey.includes("YOUR_SUPABASE")
  );

  const storageKey = (code) => `secret-santa-access:${code}`;
  const readTokens = (code) => {
    try { return JSON.parse(localStorage.getItem(storageKey(code)) || "null"); }
    catch { return null; }
  };
  const saveTokens = (code, tokens) => {
    localStorage.setItem(storageKey(code), JSON.stringify(tokens));
  };

  async function api(action, payload = {}) {
    if (!isConfigured()) throw new Error("Сначала укажи URL проекта и публичный ключ Supabase в файле config.js.");
    let response;
    try {
      response = await fetch(`${config.supabaseUrl.replace(/\/$/, "")}/functions/v1/${API_ACTION}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": config.supabasePublishableKey
        },
        body: JSON.stringify({ action, ...payload })
      });
    } catch {
      throw new Error("Не удалось связаться с сервером. Проверь подключение к интернету и настройки Supabase.");
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      const messages = {
        ROOM_NOT_FOUND: "Комната не найдена. Проверь ссылку-приглашение.",
        ROOM_CLOSED: "Администратор уже провёл жеребьёвку. Новые участники больше не принимаются.",
        TOKEN_INVALID: "Не удалось подтвердить доступ. Возможно, данные этого браузера были очищены.",
        ALREADY_STARTED: "Жеребьёвка уже проведена.",
        NOT_ENOUGH_PARTICIPANTS: "Для жеребьёвки нужно хотя бы два участника.",
        INVALID_INPUT: "Проверь введённые данные.",
        ADMIN_INVALID: "Не удалось подтвердить права администратора. Открой комнату на устройстве, где она была создана.",
        CANNOT_REMOVE_ADMIN: "Нельзя удалить организатора комнаты.",
        PARTICIPANT_NOT_FOUND: "Участник уже удалён или не найден."
      };
      throw new Error(messages[data.code] || data.message || "Что-то пошло не так. Попробуй ещё раз.");
    }
    return data;
  }

  function notice(text = noticeText, type = noticeType) {
    if (!text) return "";
    return `<div class="notice ${type === "success" ? "success" : ""}" role="status">${escapeHtml(text)}</div>`;
  }

  function layout(content, footer = true) {
    app.innerHTML = `
      <main class="shell">
        <header class="topbar">
          <a class="brand" href="${escapeHtml(window.location.pathname)}" aria-label="Тайный Санта — главная">
            <span class="brand-mark">✳</span><span class="brand-name">Тайный Санта</span>
          </a>
          <div class="top-note">маленькое чудо для близких</div>
        </header>
        ${content}
        ${footer ? '<footer class="footer">Сделано для тех, кто любит <strong>дарить</strong> 🎁</footer>' : ""}
      </main>`;
  }

  function setNotice(text = "", type = "") {
    noticeText = text;
    noticeType = type;
  }

  function roomUrl(code) {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("room", code);
    return url.href;
  }

  async function copyText(text, button) {
    const original = button ? button.textContent : "";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const input = document.createElement("textarea");
      input.value = text;
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.appendChild(input);
      input.select();
      const copied = document.execCommand("copy");
      input.remove();
      if (!copied) {
        window.prompt("Скопируй ссылку:", text);
        return;
      }
    }
    if (button) {
      button.textContent = "Скопировано ✓";
      window.setTimeout(() => { button.textContent = original; }, 1700);
    }
  }

  function renderLanding(error = "") {
    layout(`
      <section class="hero">
        <div class="eyebrow"><span class="eyebrow-dot"></span> праздник начинается здесь</div>
        <h1>Тайный <span>Санта</span></h1>
        <p class="hero-copy">Собери друзей, проведи тайную жеребьёвку и узнай, кому предстоит выбрать особенный подарок. Никаких лишних раскрытий — только магия сюрприза.</p>
      </section>
      ${error ? `<div class="notice">${escapeHtml(error)}</div>` : ""}
      <section class="content-grid">
        <div class="card form-card">
          <div class="card-kicker">01 / организатор</div>
          <h2>Создать комнату</h2>
          <p class="card-intro">Ты станешь администратором и автоматически попадёшь в список участников.</p>
          <form id="create-form">
            <div class="field">
              <label for="room-name">Название комнаты</label>
              <input id="room-name" name="roomName" maxlength="80" placeholder="Например, Новый год 2026" value="Тайный Санта 2026">
            </div>
            <div class="field">
              <label for="admin-name">Твоё имя</label>
              <input id="admin-name" name="adminName" maxlength="60" required placeholder="Как тебя будут видеть друзья">
            </div>
            <div class="field">
              <label for="admin-wishlist">Твой лист желаний <span class="field-hint">— необязательно</span></label>
              <textarea id="admin-wishlist" name="wishlist" maxlength="${MAX_WISHLIST}" placeholder="Что тебе было бы приятно получить? Можно заполнить позже."></textarea>
            </div>
            <button class="button full" type="submit">Создать комнату <span class="arrow">↗</span></button>
          </form>
        </div>
        <aside class="card side-panel">
          <div>
            <div class="side-label">как это работает</div>
            <h2>Подарки любят секреты.</h2>
            <p>Каждый получает одного человека, которому готовит подарок. Но имя своего дарителя никто не узнаёт заранее.</p>
            <ol class="steps">
              <li><span class="step-no">01</span> Создай комнату и отправь ссылку</li>
              <li><span class="step-no">02</span> Друзья добавятся и напишут желания</li>
              <li><span class="step-no">03</span> Запусти жеребьёвку и готовь сюрпризы</li>
            </ol>
          </div>
          <div class="side-snow">✳</div>
        </aside>
      </section>
      <section class="join-wrap" style="margin-top:18px">
        <div class="card form-card">
          <div class="card-kicker">02 / приглашение</div>
          <h2>Уже есть код комнаты?</h2>
          <p class="card-intro">Открой ссылку от организатора или введи код приглашения.</p>
          <form id="code-form" class="invite-row">
            <input id="invite-code" aria-label="Код комнаты" maxlength="12" placeholder="КОД КОМНАТЫ" style="flex:1;min-width:0;height:44px;padding:0 12px;border:1px solid #e4ded3;border-radius:11px;background:#fffefa;letter-spacing:.1em;text-transform:uppercase">
            <button class="button" type="submit">Войти <span class="arrow">→</span></button>
          </form>
        </div>
      </section>
    `);

    document.getElementById("create-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = event.currentTarget.querySelector("button[type=submit]");
      const form = new FormData(event.currentTarget);
      const adminName = String(form.get("adminName") || "").trim();
      if (!adminName) return;
      button.disabled = true;
      button.textContent = "Создаём комнату…";
      try {
        const result = await api("create_room", {
          room_name: String(form.get("roomName") || "").trim(),
          admin_name: adminName,
          wishlist: String(form.get("wishlist") || "").trim()
        });
        roomCode = result.room_code;
        saveTokens(roomCode, { participantToken: result.participant_token, adminToken: result.admin_token });
        currentTokens = readTokens(roomCode);
        window.history.pushState({}, "", roomUrl(roomCode));
        await loadRoom();
      } catch (error) {
        button.disabled = false;
        button.innerHTML = 'Создать комнату <span class="arrow">↗</span>';
        renderLanding(error.message);
      }
    });

    document.getElementById("code-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const code = document.getElementById("invite-code").value.trim().toUpperCase();
      if (!/^[A-Z0-9]{8,12}$/.test(code)) {
        renderLanding("Код комнаты должен содержать от 8 до 12 латинских букв или цифр.");
        return;
      }
      window.location.href = roomUrl(code);
    });
  }

  function renderJoin(error = "") {
    layout(`
      <section class="join-wrap">
        <div class="card join-card">
          <div class="join-title-row">
            <div>
              <div class="card-kicker">ты приглашён(а)</div>
              <h1>Вступить в <span>игру</span></h1>
              <p class="card-intro" style="margin-bottom:0">Представься друзьям и, если хочешь, расскажи, о каком подарке мечтаешь.</p>
            </div>
            <div class="room-code">${escapeHtml(roomCode)}</div>
          </div>
          ${notice(error, "")}
          <form id="join-form">
            <div class="field">
              <label for="join-name">Твоё имя</label>
              <input id="join-name" name="name" maxlength="60" required autocomplete="name" placeholder="Например, Аня">
            </div>
            <div class="field">
              <label for="join-wishlist">Лист желаний <span class="field-hint">— можно пропустить и заполнить позже</span></label>
              <textarea id="join-wishlist" name="wishlist" maxlength="${MAX_WISHLIST}" placeholder="Любимые книги, хобби, идеи подарков, размер или цвет…"></textarea>
              <div class="field-hint">Пиши всё, что поможет твоему Тайному Санте выбрать подарок.</div>
            </div>
            <button class="button full" type="submit">Присоединиться <span class="arrow">↗</span></button>
          </form>
        </div>
      </section>
    `);

    document.getElementById("join-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = event.currentTarget.querySelector("button[type=submit]");
      const form = new FormData(event.currentTarget);
      button.disabled = true;
      button.textContent = "Присоединяем…";
      try {
        const result = await api("join_room", {
          room_code: roomCode,
          name: String(form.get("name") || "").trim(),
          wishlist: String(form.get("wishlist") || "").trim()
        });
        saveTokens(roomCode, { participantToken: result.participant_token });
        currentTokens = readTokens(roomCode);
        await loadRoom();
      } catch (error) {
        renderJoin(error.message);
      }
    });
  }

  function renderDashboard(message = "", messageType = "") {
    if (!currentState) return renderJoin(message);
    const room = currentState.room;
    const me = currentState.me;
    const assigned = Boolean(currentState.assigned && currentState.recipient);
    const recipient = currentState.recipient;
    const isAdmin = Boolean(currentAdminState);
    const isReady = room.status === "assigned";
    const canStart = isAdmin && currentAdminState.participant_count >= 2;
    const recipientCard = assigned ? `
      <section class="card gift-card">
        <div class="gift-label">твой счастливчик</div>
        <div class="gift-icon">✳</div>
        <h2>${escapeHtml(recipient.name)}</h2>
        <p>Именно этому человеку ты готовишь подарок. Сохрани его желания в секрете и подари немного волшебства.</p>
      </section>
      <section class="card panel">
        <div class="card-kicker">что ему / ей нравится</div>
        <h2>Лист желаний</h2>
        <p>Подсказки, которые помогут выбрать подарок.</p>
        <div class="wishlist-text ${recipient.wishlist ? "" : "wishlist-empty"}">${recipient.wishlist ? escapeHtml(recipient.wishlist) : "Пока нет пожеланий. Загляни позже — человек может дополнить список."}</div>
      </section>
    ` : `
      <section class="card panel" style="grid-column:1/-1;text-align:center;padding:38px 25px">
        <div style="font-size:38px;margin-bottom:12px">🎁</div>
        <div class="card-kicker">всё готово к сюрпризу</div>
        <h2>Твой получатель пока в секрете</h2>
        <p style="max-width:430px;margin:0 auto">Когда организатор запустит жеребьёвку, здесь появится имя человека, которому ты будешь дарить подарок. Кто дарит тебе — останется тайной.</p>
      </section>
    `;

    const adminPanel = isAdmin ? `
      <section class="card panel admin-panel">
        <div class="admin-top">
          <div>
            <div class="card-kicker">панель организатора</div>
            <h2>Участники комнаты</h2>
            <p>${currentAdminState.participant_count} ${plural(currentAdminState.participant_count, "участник", "участника", "участников")} · Ты тоже участвуешь в жеребьёвке.</p>
          </div>
          <div class="admin-actions">
            <button class="button ghost" id="copy-invite" type="button">Скопировать приглашение ↗</button>
            ${!isReady ? `<button class="button" id="start-draw" type="button" ${canStart ? "" : "disabled title=\"Нужно минимум два участника\""}>${canStart ? "Начать жеребьёвку ✳" : "Нужно 2 участника"}</button>` : '<span class="status ready">Распределение завершено</span>'}
          </div>
        </div>
        <ul class="participant-list">
         ${currentAdminState.participants.map((person) => `
          <li>
           <span>${escapeHtml(person.name)}</span>
            ${!isReady && person.id !== currentAdminState.admin_participant_id ? `
             <button
              class="button ghost"
              type="button"
              data-remove-participant="${escapeHtml(person.id)}"
              style="margin-left:10px;padding:6px 12px;font-size:12px"
             >Удалить</button>
           ` : ""}
          </li>
         `).join("")}
        </ul>
        <div class="invite-row">
          <div class="invite-url">${escapeHtml(roomUrl(roomCode))}</div>
          <button class="button ghost" id="copy-invite-small" type="button">Копировать</button>
        </div>
        <p class="helper-note">Список виден только организатору. Участники видят только своего получателя после жеребьёвки.</p>
      </section>
    ` : "";

    layout(`
      <section class="dashboard-head">
        <div>
          <div class="card-kicker">твоя комната</div>
          <h1>${escapeHtml(room.name)}</h1>
          <div class="dashboard-subtitle">Привет, ${escapeHtml(me.name)}. ${isReady ? "Пора готовить сюрприз!" : "Ожидаем начала жеребьёвки."}</div>
        </div>
        <span class="status ${isReady ? "ready" : ""}">${isReady ? "Пары распределены" : "Ожидание жеребьёвки"}</span>
      </section>
      ${notice(message, messageType)}
      <section class="dashboard-grid">
        ${recipientCard}
        <section class="card panel ${assigned ? "" : ""}">
          <div class="card-kicker">о тебе</div>
          <h2>Твой лист желаний</h2>
          <p>Его увидит человек, которому ты достанешься. Можно изменить список в любой момент.</p>
          <form id="wishlist-form">
            <div class="field">
              <textarea id="my-wishlist" maxlength="${MAX_WISHLIST}" placeholder="Напиши, что тебе нравится и какой подарок тебя порадует…">${escapeHtml(me.wishlist || "")}</textarea>
              <div class="field-hint"><span id="wishlist-count">${(me.wishlist || "").length}</span> / ${MAX_WISHLIST} символов</div>
            </div>
            <button class="button secondary full" type="submit">Сохранить лист желаний</button>
          </form>
        </section>
        ${adminPanel}
      </section>
    `);

    const wishlistInput = document.getElementById("my-wishlist");
    const count = document.getElementById("wishlist-count");
    wishlistInput.addEventListener("input", () => { count.textContent = String(wishlistInput.value.length); });
    document.getElementById("wishlist-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const button = event.currentTarget.querySelector("button[type=submit]");
      button.disabled = true;
      button.textContent = "Сохраняем…";
      try {
        await api("update_wishlist", {
          room_code: roomCode,
          participant_token: currentTokens.participantToken,
          wishlist: wishlistInput.value.trim()
        });
        currentState.me.wishlist = wishlistInput.value.trim();
        renderDashboard("Лист желаний сохранён.", "success");
      } catch (error) {
        button.disabled = false;
        button.textContent = "Сохранить лист желаний";
        setNotice(error.message, "");
        const existing = app.querySelector(".notice");
        if (existing) existing.outerHTML = notice(error.message, "");
        else app.querySelector(".dashboard-grid")?.insertAdjacentHTML("beforebegin", notice(error.message, ""));
      }
    });

    if (isAdmin) {
      const invite = roomUrl(roomCode);
      const copyOne = document.getElementById("copy-invite");
      const copyTwo = document.getElementById("copy-invite-small");
      copyOne?.addEventListener("click", () => copyText(invite, copyOne));
      copyTwo?.addEventListener("click", () => copyText(invite, copyTwo));
      document.querySelectorAll("[data-remove-participant]").forEach((button) => {
        button.addEventListener("click", async () => {
          const participantId = button.dataset.removeParticipant;
          const participant = currentAdminState.participants.find(
            (person) => person.id === participantId
          );

          if (!participant) return;

          if (!window.confirm(
            `Удалить участника «${participant.name}» из комнаты? Это действие нельзя отменить.`
          )) return;

          button.disabled = true;
          button.textContent = "Удаляем…";

          try {
            await api("remove_participant", {
              room_code: roomCode,
              admin_token: currentTokens.adminToken,
              participant_id: participantId
            });

            await loadRoom("Участник удалён.", "success");
          } catch (error) {
            await loadRoom(error.message);
          }
        });
      });
      document.getElementById("start-draw")?.addEventListener("click", async (event) => {
        const button = event.currentTarget;
        if (!window.confirm("Запустить жеребьёвку? После этого новые участники не смогут присоединиться, а пары изменить будет нельзя.")) return;
        button.disabled = true;
        button.textContent = "Распределяем…";
        try {
          await api("start_draw", { room_code: roomCode, admin_token: currentTokens.adminToken });
          await loadRoom("Жеребьёвка завершена! Каждый участник получил своего человека.", "success");
        } catch (error) {
          await loadRoom(error.message, "");
        }
      });
    }
  }

  function plural(number, one, few, many) {
    const n = Math.abs(number) % 100;
    const last = n % 10;
    if (n > 10 && n < 20) return many;
    if (last > 1 && last < 5) return few;
    if (last === 1) return one;
    return many;
  }

  async function loadRoom(message = "", type = "") {
    if (!roomCode) return renderLanding();
    currentTokens = currentTokens || readTokens(roomCode);
    if (!currentTokens?.participantToken) return renderJoin(message);
    try {
      currentState = await api("get_state", {
        room_code: roomCode,
        participant_token: currentTokens.participantToken
      });
      currentAdminState = null;
      if (currentTokens.adminToken) {
        try {
          currentAdminState = await api("admin_state", {
            room_code: roomCode,
            admin_token: currentTokens.adminToken
          });
        } catch {
          currentAdminState = null;
        }
      }
      renderDashboard(message, type);
    } catch (error) {
      currentState = null;
      if (error.message.includes("подтвердить доступ") || error.message.includes("данные этого браузера")) {
        localStorage.removeItem(storageKey(roomCode));
        currentTokens = null;
        renderJoin(error.message);
      } else {
        layout(`<section class="join-wrap"><div class="card form-card"><div class="card-kicker">комната ${escapeHtml(roomCode)}</div><h2>Не удалось открыть комнату</h2>${notice(error.message)}<button class="button full" id="retry-load" type="button">Попробовать ещё раз</button></div></section>`);
        document.getElementById("retry-load").addEventListener("click", () => loadRoom());
      }
    }
  }

  async function init() {
    if (!isConfigured()) {
      layout(`
        <section class="join-wrap"><div class="card form-card">
          <div class="card-kicker">нужна настройка</div>
          <h2>Подключи Supabase</h2>
          <p class="card-intro">Открой <strong>config.js</strong> и замени <code>YOUR_PROJECT_REF</code> и <code>YOUR_SUPABASE_PUBLISHABLE_KEY</code> на URL проекта и публичный ключ из Supabase → Project Settings → API.</p>
          <p class="helper-note">Секретный service role key в этот файл добавлять нельзя.</p>
        </div></section>
      `);
      return;
    }
    if (roomCode) {
      await loadRoom();
    } else {
      renderLanding();
    }
  }

  init();
})();
