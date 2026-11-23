import { withSupabase } from "npm:@supabase/server@1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

class ApiError extends Error {
  status: number;
  code: string;
  constructor(code: string, message: string, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function requiredText(value: unknown, field: string, maxLength: number): string {
  const result = typeof value === "string" ? value.trim() : "";
  if (!result || result.length > maxLength) {
    throw new ApiError("INVALID_INPUT", `Поле «${field}» обязательно (до ${maxLength} символов).`);
  }
  return result;
}

function optionalText(value: unknown, maxLength: number): string {
  const result = typeof value === "string" ? value.trim() : "";
  if (result.length > maxLength) {
    throw new ApiError("INVALID_INPUT", `Текст не должен превышать ${maxLength} символов.`);
  }
  return result;
}

function roomCode(value: unknown): string {
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!/^[A-Z0-9]{8,12}$/.test(code)) {
    throw new ApiError("INVALID_INPUT", "Некорректный код комнаты.");
  }
  return code;
}

function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomCode(length = 10): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function getRoom(db: any, code: string) {
  const { data, error } = await db
    .from("santa_rooms")
    .select("id, code, name, status, admin_token_hash")
    .eq("code", code)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError("ROOM_NOT_FOUND", "Комната не найдена.", 404);
  return data;
}

async function getParticipant(db: any, roomId: string, token: string) {
  const { data, error } = await db
    .from("santa_participants")
    .select("id, room_id, name, wishlist")
    .eq("room_id", roomId)
    .eq("token_hash", await sha256(token))
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError("TOKEN_INVALID", "Неверный токен участника.", 401);
  return data;
}

async function ensureAdmin(room: { admin_token_hash: string }, token: string) {
  if (!token || await sha256(token) !== room.admin_token_hash) {
    throw new ApiError("ADMIN_INVALID", "Неверный токен администратора.", 403);
  }
}

function randomInt(maxExclusive: number): number {
  if (maxExclusive <= 0) throw new Error("maxExclusive must be positive");
  const range = 0x100000000;
  const limit = Math.floor(range / maxExclusive) * maxExclusive;
  const buffer = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(buffer);
    value = buffer[0];
  } while (value >= limit);
  return value % maxExclusive;
}

function shuffle<T>(items: T[]): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index--) {
    const other = randomInt(index + 1);
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

async function createRoom(db: any, body: Record<string, unknown>) {
  const name = optionalText(body.room_name, 80) || "Тайный Санта";
  const adminName = requiredText(body.admin_name, "Имя", 60);
  const wishlist = optionalText(body.wishlist, 4000);
  const adminToken = randomToken();
  const participantToken = randomToken();

  let room: { id: string; code: string; name: string } | null = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode();
    const { data, error } = await db
      .from("santa_rooms")
      .insert({
        code,
        name,
        admin_token_hash: await sha256(adminToken),
        status: "waiting",
      })
      .select("id, code, name")
      .single();
    if (!error && data) {
      room = data;
      break;
    }
    if (error?.code !== "23505") throw error;
  }

  if (!room) throw new ApiError("CREATE_FAILED", "Не удалось создать комнату. Попробуй ещё раз.", 500);

  const { data: participant, error: participantError } = await db
    .from("santa_participants")
    .insert({
      room_id: room.id,
      name: adminName,
      wishlist,
      token_hash: await sha256(participantToken),
    })
    .select("id")
    .single();

  if (participantError || !participant) {
    await db.from("santa_rooms").delete().eq("id", room.id);
    throw participantError || new Error("Could not create admin participant");
  }

  return {
    ok: true,
    room_code: room.code,
    room_name: room.name,
    participant_id: participant.id,
    participant_token: participantToken,
    admin_token: adminToken,
  };
}

async function joinRoom(db: any, body: Record<string, unknown>) {
  const code = roomCode(body.room_code);
  const name = requiredText(body.name, "Имя", 60);
  const wishlist = optionalText(body.wishlist, 4000);
  const room = await getRoom(db, code);
  if (room.status !== "waiting") {
    throw new ApiError("ROOM_CLOSED", "Жеребьёвка уже проведена, комната закрыта для новых участников.", 409);
  }

  const participantToken = randomToken();
  const { error } = await db.rpc("join_santa_room", {
    p_room_id: room.id,
    p_name: name,
    p_wishlist: wishlist,
    p_token_hash: await sha256(participantToken),
  });
  if (error) {
    if (String(error.message).includes("room_closed")) {
      throw new ApiError("ROOM_CLOSED", "Жеребьёвка уже проведена, комната закрыта для новых участников.", 409);
    }
    throw error;
  }

  return { ok: true, participant_token: participantToken };
}

async function getState(db: any, body: Record<string, unknown>) {
  const code = roomCode(body.room_code);
  const token = requiredText(body.participant_token, "Токен участника", 200);
  const room = await getRoom(db, code);
  const participant = await getParticipant(db, room.id, token);

  const { data: assignment, error: assignmentError } = await db
    .from("santa_assignments")
    .select("recipient_id")
    .eq("room_id", room.id)
    .eq("giver_id", participant.id)
    .maybeSingle();
  if (assignmentError) throw assignmentError;

  let recipient: { name: string; wishlist: string } | null = null;
  if (assignment) {
    const { data, error } = await db
      .from("santa_participants")
      .select("name, wishlist")
      .eq("room_id", room.id)
      .eq("id", assignment.recipient_id)
      .single();
    if (error) throw error;
    recipient = data;
  }

  // Возвращаем только назначенного этому участнику получателя.
  // Никогда не возвращаем participant_id дарителя или список входящих назначений.
  return {
    ok: true,
    room: { code: room.code, name: room.name, status: room.status },
    me: { name: participant.name, wishlist: participant.wishlist },
    assigned: Boolean(recipient),
    recipient,
  };
}

async function updateWishlist(db: any, body: Record<string, unknown>) {
  const code = roomCode(body.room_code);
  const token = requiredText(body.participant_token, "Токен участника", 200);
  const wishlist = optionalText(body.wishlist, 4000);
  const room = await getRoom(db, code);
  const participant = await getParticipant(db, room.id, token);

  const { error } = await db
    .from("santa_participants")
    .update({ wishlist })
    .eq("id", participant.id)
    .eq("room_id", room.id);
  if (error) throw error;
  return { ok: true };
}

async function adminState(db: any, body: Record<string, unknown>) {
  const code = roomCode(body.room_code);
  const token = requiredText(body.admin_token, "Токен администратора", 200);
  const room = await getRoom(db, code);
  await ensureAdmin(room, token);

  const { data: participants, error } = await db
    .from("santa_participants")
    .select("name, joined_at")
    .eq("room_id", room.id)
    .order("joined_at", { ascending: true });
  if (error) throw error;

  return {
    ok: true,
    room_status: room.status,
    participant_count: participants.length,
    participants,
  };
}

async function startDraw(db: any, body: Record<string, unknown>) {
  const code = roomCode(body.room_code);
  const token = requiredText(body.admin_token, "Токен администратора", 200);
  const room = await getRoom(db, code);
  await ensureAdmin(room, token);
  if (room.status !== "waiting") {
    throw new ApiError("ALREADY_STARTED", "Жеребьёвка уже проведена.", 409);
  }

  const { data: participants, error } = await db
    .from("santa_participants")
    .select("id")
    .eq("room_id", room.id);
  if (error) throw error;
  // Supabase Edge Function editor may infer untyped query results as unknown.
  // Narrow the selected rows explicitly before using participant IDs.
  const participantRows = (participants ?? []) as Array<{ id: string }>;
  if (participantRows.length < 2) {
    throw new ApiError("NOT_ENOUGH_PARTICIPANTS", "Нужно хотя бы два участника.", 409);
  }

  // Случайная перестановка плюс случайный ненулевой циклический сдвиг.
  // Так каждый получает ровно одного человека, и никто не получает самого себя.
  const shuffled = shuffle(participantRows);
  const offset = 1 + randomInt(shuffled.length - 1);
  const pairs = shuffled.map((person, index) => ({
    giver_id: person.id,
    recipient_id: shuffled[(index + offset) % shuffled.length].id,
  }));

  const { error: drawError } = await db.rpc("commit_santa_draw", {
    p_room_id: room.id,
    p_pairs: pairs,
  });
  if (drawError) {
    if (String(drawError.message).includes("already_started")) {
      throw new ApiError("ALREADY_STARTED", "Жеребьёвка уже проведена.", 409);
    }
    console.error("Draw commit failed:", drawError);
    throw new ApiError("DRAW_FAILED", "Не получилось сохранить жеребьёвку. Попробуй ещё раз.", 500);
  }

  return { ok: true, status: "assigned" };
}

Deno.serve(
  withSupabase({ auth: "publishable" }, async (request, ctx) => {
    // withSupabase проверяет Publishable key из apikey и предоставляет
    // серверный клиент, авторизованный Secret key, только внутри функции.
    const db = ctx.supabaseAdmin;

    if (request.method !== "POST") {
      return json({ ok: false, code: "METHOD_NOT_ALLOWED", message: "Используй POST." }, 405);
    }

    try {
      const body = await request.json();
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new ApiError("INVALID_INPUT", "Некорректный запрос.");
      }

      const action = body.action;
      let result: Record<string, unknown>;
      switch (action) {
        case "create_room": result = await createRoom(db, body); break;
        case "join_room": result = await joinRoom(db, body); break;
        case "get_state": result = await getState(db, body); break;
        case "update_wishlist": result = await updateWishlist(db, body); break;
        case "admin_state": result = await adminState(db, body); break;
        case "start_draw": result = await startDraw(db, body); break;
        default: throw new ApiError("INVALID_INPUT", "Неизвестное действие.");
      }
      return json(result);
    } catch (error) {
      if (error instanceof ApiError) {
        return json({ ok: false, code: error.code, message: error.message }, error.status);
      }
      console.error("Secret Santa API error:", error);
      return json({ ok: false, code: "SERVER_ERROR", message: "Внутренняя ошибка. Попробуй позже." }, 500);
    }
  }),
);
