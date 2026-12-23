import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { sourceFromRoom, sourceDigest } from './competition-source.js';
import { Competitions } from './competitions.js';
import { CompetitionTables } from './competition-tables.js';
import { createStudioReleaseApi } from './studio-release-api.js';
import { Tournaments } from './tournaments.js';
import { competitionRoute } from './competition-http.js';
import { createStoreReferences } from './store-reference-service.js';
import { storeReferenceRoute } from './store-reference-http.js';
import { podGroupRoute, wantsPodSnapshot } from './pod-group-http.js';
import { createExternalAttendance, externalAttendanceRoute } from './external-attendance.js';
import { createFriendlyChallengeLive } from './pod-friendly-challenge-live.js';
import { communityUpdatesOptions } from '../../client/account-export-contract.mjs';
import { CommunityMentionDelivery } from './community-mention-delivery.js';
import { CommunityFriendlyChallengeDelivery } from './community-friendly-challenge-delivery.js';
import { PodFriendlyChallenges } from './pod-friendly-challenge-service.js';
import { PodPlayerToPodChallenges } from './pod-player-to-pod-challenge-service.js';
import { PodToPlayerChallenges } from './pod-to-player-challenge-service.js';
import { PodToPlayerActionEnvelope } from './pod-to-player-action-envelope.js';
import { podToPlayerRoute } from './pod-to-player-http.js';
import { PodScopedChallengeAccess } from './pod-scoped-challenge-access.js';
import { coordinateCompetitionWrites } from './competition-write-coordinator.js';
import { createCommunityPodCursor } from './community-pod-cursor.js';
import { createPodAudienceReceipts } from './pod-audience-receipts.js';
import { createPodLiveAudience } from './pod-live-audience.js';
import { createPodGroupLive } from './pod-group-live.js';
import { podGroupExportRoute } from './pod-group-export-http.js';
import { PodGroupOwnedExportService } from './pod-group-owned-export-service.js';
import { PodGroupRegistry } from './pod-group-registry.js';
import { PodGroupService } from './pod-group-service.js';
import { accountDeckRoute } from './account-decks-http.js';
import { AccountDeletion } from './account-deletion.js';
import { createAccountDeletionWithCleanup } from './account-cleanup-participants.js';
import { CommunityInboxStore } from './community-inbox-store.js';
import { CommunityInboxOwnedExportService } from './community-inbox-owned-export-service.js';
import { communityInboxExportRoute } from './community-inbox-export-http.js';
import { CommunityInboxService } from './community-inbox-service.js';
import { CommunityWebPushDevices, createCommunityWebPush } from './community-web-push.js';
import { CommunityPushFixtureDevices, communityPushFixtureRoute, createCommunityPushFixture } from './community-push-fixture.js';
import { CommunityReplyDelivery } from './community-reply-delivery.js';
import { CommunityInvitationDelivery } from './community-invitation-delivery.js';
import { CommunityMeetupAnnouncementDelivery } from './community-meetup-announcement-delivery.js';
import { PodGameStorySources } from './pod-game-story.js';
import { DeckFieldNoteSources } from './deck-field-note-sources.js';
import { communityInboxRoute } from './community-inbox-http.js';
import { ExistingAccountAuthority } from './existing-account-authority.js';
import { MeetupInvitationBlocks } from './meetup-invitation-blocks.js';
import { meetupInvitationBlocksRoute } from './meetup-invitation-blocks-http.js';
import { createNearbyDiscovery } from './community-nearby-service.js';
import { nearbyRoute } from './community-nearby-http.js';
import { createNearbyPodDiscovery } from './community-nearby-pod-service.js';
import { createNearbyPodPosts, resolveNearbyPodPost } from './community-nearby-pod-posts.js';
import { createSocialRechecks } from './community-social-rechecks.js';
import { CommunityAvailability } from './community-availability.js';
import { createCommunitySocial, communitySocialRoute, isCommunitySocialStream, socialAccountData } from './community-social-http.js';
import { nearbyPodRoute } from './community-nearby-pod-http.js';
import { createNearbyRequestService } from './community-nearby-request-service.js';
import { nearbyRequestRoute } from './community-nearby-request-http.js';
import { captureNearbyStagingCohort, configuredNearbyAreas, scopedPublicGames, publicGameGuests } from './community-nearby-staging.js';
import { createPublicIntroductionService } from './public-introduction-service.js';
import { publicIntroductionRoute } from './public-introduction-http.js';
import { createPublicIntroductionReportService } from './public-introduction-report-service.js';
import { PublicIntroductionReports } from './public-introduction-reports.js';
import { NearbyPlayerReports } from './community-nearby-player-reports.js';
import { NearbyPodReports } from './community-nearby-pod-reports.js';
import { createNearbyPlayerReportService, createNearbyPodReportService } from './community-nearby-listing-report-service.js';
import { nearbyPlayerReportRoute, nearbyPodReportRoute, publicComePlayReportRoute, publicIntroductionReportRoute } from './public-introduction-report-http.js';
import { createComePlayReportService } from './public-come-play-report-service.js';
import { createPrivateFollowService } from './private-follow-service.js';
import { privateFollowRoute } from './private-follow-http.js';
import { createPublicReportReview, publicReportReviewRoute } from './public-report-review.js';
import { createPublicComePlayService } from './public-come-play-service.js';
import { publicComePlayRoute } from './public-come-play-http.js';
import { createPlayingNowService } from './playing-now-service.js';
import { playingNowRoute } from './playing-now-http.js';
import { TrackerSetupStore } from './tracker-setup-store.js';
import { extname, resolve, sep } from "node:path";
import QRCode from "qrcode";
import { SKIN_ACHIEVEMENTS, SKIN_PREREQUISITES, isAchievementSkin, isInvitationSkin } from "./appearance-collection.js";
import { NIGHT_SHIFT_ID, NIGHT_WATCH_REWARD } from "./appearance-milestones.js";
import { sameAppearanceAssetContent } from './appearance-catalog.js';
import { materializeAppearanceSkin, materializeEarnedAppearanceSkin } from './appearance-artwork-payload.js';
import { appearanceAssetReferences, publicAppearanceSkin } from "../../client/appearance-validation.js";
import { describeStudioRewards, studioRewardArtwork } from './studio-reward-rules.js';
import { studioAchievementCatalog } from './account-history.js';
import { appearanceInputError, assetMetadata, checkedAsset, checkedCatalogWrite, checkedPreviewSkin, checkAppearanceRevision, checkPublishedDraft, isRestrictedAppearanceSource } from "./appearance-studio-boundary.js";
import { activeGameDurationMs, measureLedgerReads, NullPlaytestLedger, recapFromRoom } from "./playtest-ledger.js";
import { TableDeviceActivity, normalizedTableDeviceId } from "./table-device-activity.js";
import { ProductMeasurement } from "./product-measurement.js";
import { blankMatchMoment, chooseMatchMoment, RECENT_ACCOLADE_LIMIT, recordMatchMoment, recordTurnMoment, tableMatchMomentDecisions } from "./match-moments.js";
import { nextGameStarterPolicy } from "../../client/next-game-starter.js";
import { startingCommanderEvidenceFor } from './starting-commander-evidence.js';

const JOIN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MUTABLE_COUNTERS = new Set(["life", "radiation", "poison", "energy", "generic", "commanderDamage"]);
const COMMANDER_IDENTITY_TTL_MS = 6 * 60 * 60 * 1000;
const COMMANDER_LOOKUP_TIMEOUT_MS = 6_000;
const COMMANDER_LOOKUP_MIN_INTERVAL_MS = 100;
const MAX_RECENT_OPERATION_IDS = 100;
const RECENT_COMPLETED_GAMES = 3;
const SSE_KEEPALIVE_MS = 25_000;
const REQUEST_LOG_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const REQUEST_LOG_FEATURES = new Set([
  "account", "appearance-studio", "cards", "commander-identity", "connections", "developer",
  "feedback", "game-layout", "game-skins", "recovery", "rooms", "static",
]);
// This is the shared-table contract, not a browser or visual build number.
// Future clients can advertise support for more than one table protocol.
const CURRENT_TABLE_PROTOCOL_VERSION = 3;
const LEGACY_TABLE_PROTOCOL_VERSION = 1;
const MAX_TABLE_PROTOCOL_VERSION = 100;
const DICE_IDENTITY_COLORS = { w: "#eee4c9", u: "#4f92c6", b: "#6f5b91", r: "#bd5a4c", g: "#4f8a63" };
const STARTER_SKINS = Object.freeze([
  Object.freeze({ id: "staging-slate", name: "Slate", status: "Approved", edited: "Starter skin", background: "#101b2c", surface: "#1d2c42", accent: "#a9cff5", secondary: "#6386ad", text: "#f4f8ff", muted: "#c2d1e2", interfaceStyle: "button", modeLayouts: {} }),
  Object.freeze({ id: "staging-ember", name: "Ember", status: "Approved", edited: "Starter skin", background: "#25170f", surface: "#402616", accent: "#f2b866", secondary: "#a5663c", text: "#fff4e5", muted: "#e5c7a8", interfaceStyle: "button", modeLayouts: {} }),
]);
const STATIC_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".svg", "image/svg+xml"],
  [".webmanifest", "application/manifest+json"],
]);

const permissionsPolicy = 'camera=(self), microphone=(), geolocation=';

async function serveStatic(res, staticDir, pathname, allowNearbyLocation) {
  if (!staticDir) return false;
  const root = resolve(staticDir);
  const requested = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const filePath = resolve(root, requested);
  if (filePath !== root && !filePath.startsWith(`${root}${sep}`)) return false;
  try {
    if (!(await stat(filePath)).isFile()) return false;
    const body = await readFile(filePath);
    res.writeHead(200, {
      "content-type": STATIC_TYPES.get(extname(filePath).toLowerCase()) ?? "application/octet-stream",
      "cache-control": allowNearbyLocation ? "no-store" : pathname === "/" || pathname.endsWith(".html") ? "no-cache" : "public, max-age=300",
      ...(allowNearbyLocation ? { "permissions-policy": permissionsPolicy + "(self)" } : {}),
    });
    res.end(body);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function opaque(bytes = 24) {
  return randomBytes(bytes).toString("base64url");
}

function tokenHash(token) {
  return createHash("sha256").update(token).digest();
}

function tokenMatches(token, expectedHash) {
  if (typeof token !== "string" || !Buffer.isBuffer(expectedHash)) return false;
  return timingSafeEqual(tokenHash(token), expectedHash);
}

function supportedTableProtocols(input) {
  if (input === undefined) return [LEGACY_TABLE_PROTOCOL_VERSION];
  if (!Array.isArray(input) || !input.length || input.length > 8
    || input.some((version) => !Number.isInteger(version) || version < 1 || version > MAX_TABLE_PROTOCOL_VERSION)) {
    throw Object.assign(new Error("supportedTableProtocols must be a short list of positive protocol versions"), { status: 400, code: "INVALID_INPUT" });
  }
  return [...new Set(input)].sort((left, right) => left - right);
}

function roomProtocolVersion(value) {
  if (value === undefined) return LEGACY_TABLE_PROTOCOL_VERSION;
  if (!Number.isInteger(value) || value < 1 || value > MAX_TABLE_PROTOCOL_VERSION) {
    throw Object.assign(new Error("The saved table protocol is invalid"), { status: 422, code: "INVALID_RECOVERY_RECORD" });
  }
  return value;
}

function encodedHash(hash) { return Buffer.from(hash).toString("base64url"); }
// Public game discriminator for delayed taps. It grants no seat authority
// and stays stable when turn timers shift or a saved room is restored.
function lifeEpoch(room) { return encodedHash(tokenHash("life:" + room.gameId)).slice(0, 16); }
function decodedHash(hash) { return Buffer.from(String(hash), "base64url"); }

function json(res, status, body, extraHeaders = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...extraHeaders,
  });
  res.end(data);
}

function publishedGameSkins(catalog, reservedSkins = []) {
  const starterIds = new Set(STARTER_SKINS.map(skin => skin.id));
  const catalogSkins = (catalog.skins || []).filter(skin =>
    skin?.status === "Approved" && !starterIds.has(skin.id)
    && !isAchievementSkin(skin.id) && !isInvitationSkin(skin.id) && !isRestrictedAppearanceSource(skin, catalog, {reservedSkins}));
  return [...catalogSkins, ...STARTER_SKINS];
}

async function serveJoinQr(res, code, origin) {
  const joinUrl = new URL("/", origin);
  joinUrl.searchParams.set("join", code);
  const svg = await QRCode.toString(joinUrl.toString(), { type: "svg", errorCorrectionLevel: "M", margin: 1, width: 320 });
  res.writeHead(200, {
    "content-type": "image/svg+xml; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
  });
  res.end(svg);
}

function diceSkin(key) {
  const normalized = String(key || "").toLowerCase();
  if (!/^(c|w?u?b?r?g?)$/.test(normalized) || normalized === "") return null;
  const colors = normalized === "c" ? ["#80613c", "#3f2c1d"] : [...normalized].map(color => DICE_IDENTITY_COLORS[color]);
  if (colors.some(color => !color)) return null;
  const stops = colors.map((color, index) => `<stop offset="${Math.round(index * 100 / Math.max(colors.length - 1, 1))}%" stop-color="${color}"/>`).join("");
  const label = normalized === "c" ? "Colorless" : normalized.toUpperCase();
  const config = { name: `Fivefold Arc ${label}`, systemName: `fivefold-${normalized}`, author: "Fivefold Arc", version: 1, extends: "default", material: { type: "color", diffuseTexture: { light: "skin.svg", dark: "skin.svg" }, diffuseLevel: 1 }, diceAvailable: ["d20"] };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1024 1024"><defs><linearGradient id="gem" x1="0" y1="0" x2="1" y2="1">${stops}</linearGradient><radialGradient id="shine" cx="28%" cy="18%" r="80%"><stop offset="0" stop-color="#ffffff" stop-opacity=".38"/><stop offset=".42" stop-color="#ffffff" stop-opacity="0"/><stop offset="1" stop-color="#09070c" stop-opacity=".32"/></radialGradient></defs><rect width="1024" height="1024" fill="url(#gem)"/><path d="M0 0 512 0 280 512Z M512 0 1024 0 760 512Z M0 1024 512 1024 280 512Z M512 1024 1024 1024 760 512Z" fill="#ffffff" fill-opacity=".11"/><rect width="1024" height="1024" fill="url(#shine)"/><image x="0" y="0" width="1024" height="1024" href="/vendor/dice-box/assets/themes/default/diffuse-light.png" xlink:href="/vendor/dice-box/assets/themes/default/diffuse-light.png"/></svg>`;
  return { config, svg };
}

function serveDiceSkin(res, key, file) {
  const skin = diceSkin(key); if (!skin) return false;
  if (file === "theme.config.json") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" }); res.end(JSON.stringify(skin.config)); return true;
  }
  if (file === "skin.svg") {
    res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "public, max-age=300" }); res.end(skin.svg); return true;
  }
  return false;
}

function errorBody(code, message, snapshot) {
  return { error: { code, message }, ...(snapshot ? { snapshot } : {}) };
}

async function readJson(req, limit = 32 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("Request body is too large"), { status: 413, code: "BODY_TOO_LARGE" });
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Request body must be valid JSON"), { status: 400, code: "INVALID_JSON" });
  }
}

function asInteger(value, name, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw Object.assign(new Error(`${name} must be an integer from ${min} to ${max}`), { status: 400, code: "INVALID_INPUT" });
  }
  return value;
}

const CLIENT_DIAGNOSTIC_KINDS = new Set(["session_started", "visibility_changed", "sse_error", "protocol_error", "webgl_context_lost", "unhandled_error", "connection_incident"]);
const CONNECTION_DIAGNOSTIC_OPERATIONS = new Set(["sse", "heartbeat", "room_read", "seat_reclaim"]);
const CONNECTION_DIAGNOSTIC_OUTCOMES = new Set(["failed", "recovered"]);
const CONNECTION_DIAGNOSTIC_REASONS = new Set(["event_source_error", "network_error", "http_error", "ownership_missing"]);
const CLIENT_DIAGNOSTIC_ERROR_CODES = new Set(["CLIENT_TYPE_ERROR", "CLIENT_REFERENCE_ERROR", "CLIENT_SYNTAX_ERROR", "CLIENT_RANGE_ERROR", "CLIENT_ABORT_ERROR", "CLIENT_NETWORK_ERROR", "CLIENT_SECURITY_ERROR", "CLIENT_NOT_ALLOWED_ERROR", "CLIENT_OTHER_ERROR", "SERVER_CONNECTION_EXPIRED", "SERVER_NOT_SEAT_OWNER", "SERVER_ROOM_NOT_FOUND", "SERVER_VERSION_CONFLICT", "SERVER_NOT_FOUND", "SERVER_OTHER_ERROR"]);
function normalizeClientDiagnostic(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input) || !CLIENT_DIAGNOSTIC_KINDS.has(input.kind)) {
    throw Object.assign(new Error("Diagnostic kind is invalid"), { status: 400, code: "INVALID_INPUT" });
  }
  const build = typeof input.build === "string" && /^[A-Za-z0-9._-]{1,32}$/.test(input.build) ? input.build : "unknown";
  const viewport = ["compact", "phone", "wide", "unknown"].includes(input.viewport) ? input.viewport : "unknown";
  const deviceMemoryGb = ["unknown", "1", "2", "4", "8", "8plus"].includes(String(input.deviceMemoryGb)) ? String(input.deviceMemoryGb) : "unknown";
  const visibility = ["visible", "hidden", "unknown"].includes(input.visibility) ? input.visibility : "unknown";
  const jsHeapMb = Number.isInteger(input.jsHeapMb) && input.jsHeapMb >= 0 && input.jsHeapMb <= 2048 ? input.jsHeapMb : null;
  const errorCode = input.errorCode === null || input.errorCode === undefined ? null : (CLIENT_DIAGNOSTIC_ERROR_CODES.has(input.errorCode) ? input.errorCode : null);
  if (input.errorCode !== null && input.errorCode !== undefined && errorCode === null) throw Object.assign(new Error("errorCode is invalid"), { status: 400, code: "INVALID_INPUT" });
  const base = { kind: input.kind, build, viewport, deviceMemoryGb, visibility, jsHeapMb, ...(errorCode ? { errorCode } : {}) };
  if (input.kind !== "connection_incident") return base;
  if (!CONNECTION_DIAGNOSTIC_OPERATIONS.has(input.operation) || !CONNECTION_DIAGNOSTIC_OUTCOMES.has(input.outcome) || !CONNECTION_DIAGNOSTIC_REASONS.has(input.reason)) {
    throw Object.assign(new Error("Connection diagnostic details are invalid"), { status: 400, code: "INVALID_INPUT" });
  }
  const reconnectAttempts = asInteger(input.reconnectAttempts, "reconnectAttempts", 0, 100);
  const occurrences = asInteger(input.occurrences, "occurrences", 1, 10_000);
  const durationMs = asInteger(input.durationMs, "durationMs", 0, 3_600_000);
  const httpStatus = input.httpStatus === null || input.httpStatus === undefined ? null : asInteger(input.httpStatus, "httpStatus", 400, 599);
  return { ...base, operation: input.operation, outcome: input.outcome, reason: input.reason, reconnectAttempts, occurrences, durationMs, httpStatus, errorCode };
}

function normalizeName(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "string") throw Object.assign(new Error("name must be text"), { status: 400, code: "INVALID_INPUT" });
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (!name || Array.from(name).length > 24 || /[\p{Cc}\p{Cf}]/u.test(name)) {
    throw Object.assign(new Error("name must contain 1 to 24 printable characters"), { status: 400, code: "INVALID_INPUT" });
  }
  return name;
}

function normalizeCardName(value) {
  if (typeof value !== "string") throw Object.assign(new Error("Card name must be text"), { status: 400, code: "INVALID_INPUT" });
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (!name || Array.from(name).length > 120 || /[\p{Cc}\p{Cf}]/u.test(name)) throw Object.assign(new Error("Enter a card name of up to 120 printable characters"), { status: 400, code: "INVALID_INPUT" });
  return name;
}

function normalizeCommanderCount(value, fallback = 1) {
  if (value === undefined) return fallback;
  return asInteger(value, "commanderCount", 1, 2);
}

function normalizeGameFormat(value) {
  if (value === undefined) return "commander";
  if (!["commander", "casual", "custom"].includes(value)) throw Object.assign(new Error("gameFormat is invalid"), { status: 400, code: "INVALID_INPUT" });
  return value;
}

function normalizeCommanderNames(value, commanderCount, fallback = []) {
  if (value === undefined) return Array.from({ length: commanderCount }, (_, slot) => fallback[slot] || "");
  if (!Array.isArray(value) || value.length !== commanderCount) {
    throw Object.assign(new Error("commanderNames must contain one name for each commander"), { status: 400, code: "INVALID_INPUT" });
  }
  return value.map((candidate) => {
    if (typeof candidate !== "string") throw Object.assign(new Error("commander names must be text"), { status: 400, code: "INVALID_INPUT" });
    const name = candidate.normalize("NFC").trim().replace(/\s+/gu, " ");
    if (Array.from(name).length > 60 || /[\p{Cc}\p{Cf}]/u.test(name)) {
      throw Object.assign(new Error("commander names may contain up to 60 printable characters"), { status: 400, code: "INVALID_INPUT" });
    }
    return name;
  });
}

const COMMANDER_COLORS = new Set(["W", "U", "B", "R", "G"]);

export function createCommanderIdentityLookup(fetchImpl = fetch, { timeoutMs = COMMANDER_LOOKUP_TIMEOUT_MS, now = () => Date.now() } = {}) {
  const cache = new Map();
  let nextRequestAt = 0;
  return async (rawName) => {
    const name = normalizeCommanderNames([rawName], 1)[0];
    if (!name) throw Object.assign(new Error("A commander name is required"), { status: 400, code: "INVALID_INPUT" });
    const cached = cache.get(name.toLocaleLowerCase());
    if (cached && cached.expiresAt > now()) return cached.value;
    const waitMs = Math.max(0, nextRequestAt - now());
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    nextRequestAt = now() + COMMANDER_LOOKUP_MIN_INTERVAL_MS;
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(`https://api.scryfall.com/cards/named?fuzzy=${encodeURIComponent(name)}`, { signal: abort.signal, headers: { accept: "application/json", "user-agent": "Fivefold Arc Pod Counter/0.1 (commander identity lookup)" } });
    } catch {
      throw Object.assign(new Error("Commander lookup is temporarily unavailable. You can still start without a color identity."), { status: 503, code: "COMMANDER_LOOKUP_UNAVAILABLE" });
    } finally { clearTimeout(timeout); }
    if (response.status === 404) throw Object.assign(new Error("Commander not found. Check the spelling and try again."), { status: 404, code: "COMMANDER_NOT_FOUND" });
    if (!response.ok) throw Object.assign(new Error("Commander lookup is temporarily unavailable. You can still start without a color identity."), { status: 503, code: "COMMANDER_LOOKUP_UNAVAILABLE" });
    const card = await response.json();
    const value = { name: String(card.name || name), colors: normalizeCommanderColors([Array.isArray(card.color_identity) ? card.color_identity : []], 1)[0] };
    cache.set(name.toLocaleLowerCase(), { value, expiresAt: now() + COMMANDER_IDENTITY_TTL_MS });
    return value;
  };
}

function normalizeCommanderColors(value, commanderCount, fallback = []) {
  if (value === undefined) return Array.from({ length: commanderCount }, (_, slot) => [...(fallback[slot] || [])]);
  if (!Array.isArray(value) || value.length !== commanderCount) {
    throw Object.assign(new Error("commanderColors must contain one color list for each commander"), { status: 400, code: "INVALID_INPUT" });
  }
  return value.map((colors) => {
    if (!Array.isArray(colors) || colors.some((color) => typeof color !== "string" || !COMMANDER_COLORS.has(color))) {
      throw Object.assign(new Error("commander colors must use W, U, B, R, or G"), { status: 400, code: "INVALID_INPUT" });
    }
    return [...new Set(colors)];
  });
}

function normalizeRoundLimitMinutes(value) {
  if (value === undefined || value === null || value === "") return null;
  return asInteger(value, "roundLimitMinutes", 1, 999);
}

function commanderSourceId(seatId, slot) {
  return `seat-${seatId}-commander-${slot === 0 ? "a" : "b"}`;
}

function ownCommanderSourceIds(seat, commanderCount = seat.commanderCount) {
  if (!seat.claimed) return [];
  return Array.from({ length: commanderCount }, (_, slot) => commanderSourceId(seat.seatId, slot));
}

function commanderSources(room) {
  if (room.config.gameFormat !== "commander") return [];
  return room.seats.flatMap((seat) => {
    if (!seat.claimed) return [];
    const playerLabel = seat.name;
    return Array.from({ length: seat.commanderCount }, (_, slot) => {
      const commanderName = seat.commanderNames[slot] || "";
      const colors = [...(seat.commanderColors[slot] || [])];
      return {
        id: commanderSourceId(seat.seatId, slot),
        label: commanderName || (seat.commanderCount === 1 ? playerLabel : `${playerLabel} ${slot === 0 ? "A" : "B"}`),
        ...(commanderName ? { commanderName } : {}),
        ...(colors.length ? { commanderColors: colors } : {}),
        ownerSeatId: seat.seatId,
      };
    });
  });
}

function synchronizeCommanderState(room) {
  const sources = commanderSources(room);
  for (const seat of room.seats) {
    if (!seat.claimed) {
      seat.commanderDamageReceived = {};
      seat.commanderCastCounts = {};
      continue;
    }
    const previous = seat.commanderDamageReceived && typeof seat.commanderDamageReceived === "object" ? seat.commanderDamageReceived : {};
    seat.commanderDamageReceived = Object.fromEntries(
      sources.map((source) => [source.id, Object.hasOwn(previous, source.id) ? previous[source.id] : 0]),
    );
    const previousCastCounts = seat.commanderCastCounts && typeof seat.commanderCastCounts === "object" ? seat.commanderCastCounts : {};
    seat.commanderCastCounts = Object.fromEntries(
      ownCommanderSourceIds(seat).map((sourceId) => [
        sourceId,
        Object.hasOwn(previousCastCounts, sourceId) ? previousCastCounts[sourceId] : 0,
      ]),
    );
  }
}

function seatIsEliminated(seat) {
  return Boolean(seat.alternateElimination)
    || seat.counters.life <= 0
    || seat.counters.poison >= 10
    || Object.values(seat.commanderDamageReceived || {}).some((damage) => damage >= 21);
}

function createStartingPlayerRoll(claimedSeats, selectedAt) {
  const contenderSeatIds = claimedSeats.map((seat) => seat.seatId);
  return { startedAt: selectedAt, status: "rolling", winnerSeatId: null, rounds: [{ contenderSeatIds, rolls: [] }] };
}

// A next game should normally pass first-player priority clockwise. Keep this
// on the server so every connected phone receives the same default.
function nextClaimedSeatId(seats, afterSeatId) {
  if (!seats.some((seat) => seat.claimed)) return 0;
  const start = Number.isInteger(afterSeatId) ? afterSeatId : -1;
  for (let offset = 1; offset <= seats.length; offset += 1) {
    const seatId = (start + offset + seats.length) % seats.length;
    if (seats[seatId]?.claimed) return seatId;
  }
  return 0;
}

// Card titles are requested only after player confirmation. This layer keeps no
// search cache or persistence and is intentionally separate from rules advice.
export function createCardLookup(fetchImpl = fetch, { timeoutMs = COMMANDER_LOOKUP_TIMEOUT_MS } = {}) {
  return async (rawName) => {
    const name = normalizeCardName(rawName);
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(`https://api.scryfall.com/cards/named?exact=${encodeURIComponent(name)}`, { signal: abort.signal, headers: { accept: "application/json", "user-agent": "Fivefold Arc Pod Counter/0.1 (player-confirmed card lookup)" } });
    } catch {
      throw Object.assign(new Error("Card lookup is temporarily unavailable. Check the card in Gatherer instead."), { status: 503, code: "CARD_LOOKUP_UNAVAILABLE" });
    } finally { clearTimeout(timeout); }
    if (response.status === 404) throw Object.assign(new Error("No exact card name was found. Check or edit the title, then try again."), { status: 404, code: "CARD_NOT_FOUND" });
    if (!response.ok) throw Object.assign(new Error("Card lookup is temporarily unavailable. Check the card in Gatherer instead."), { status: 503, code: "CARD_LOOKUP_UNAVAILABLE" });
    const card = await response.json();
    // Rulings are supporting material, not a substitute for Oracle text. A
    // failed rulings request must never turn a valid card lookup into an error.
    let rulings = [];
    if (typeof card.rulings_uri === "string") {
      const rulingsAbort = new AbortController();
      const rulingsTimeout = setTimeout(() => rulingsAbort.abort(), timeoutMs);
      try {
        const rulingsResponse = await fetchImpl(card.rulings_uri, { signal: rulingsAbort.signal, headers: { accept: "application/json", "user-agent": "Fivefold Arc Pod Counter/0.1 (player-confirmed card rulings)" } });
        if (rulingsResponse.ok) {
          const payload = await rulingsResponse.json();
          rulings = Array.isArray(payload.data) ? payload.data.slice(-20).map((ruling) => ({ source: String(ruling.source || "Unknown source"), publishedAt: String(ruling.published_at || "Unknown date"), comment: String(ruling.comment || "") })).filter((ruling) => ruling.comment) : [];
        }
      } catch { /* Oracle data remains usable when rulings are unavailable. */ }
      finally { clearTimeout(rulingsTimeout); }
    }
    const faces = Array.isArray(card.card_faces) ? card.card_faces.map((face) => ({ name: String(face.name || ""), typeLine: String(face.type_line || ""), manaCost: String(face.mana_cost || ""), oracleText: String(face.oracle_text || "") })).filter((face) => face.name) : [];
    const oracleText = typeof card.oracle_text === "string" ? card.oracle_text : faces.map((face) => `${face.name}${face.oracleText ? ` — ${face.oracleText}` : ""}`).join("\n");
    return { name: String(card.name || name), oracleId: typeof card.oracle_id === "string" ? card.oracle_id : null, layout: typeof card.layout === "string" ? card.layout : "normal", typeLine: typeof card.type_line === "string" ? card.type_line : "", manaCost: typeof card.mana_cost === "string" ? card.mana_cost : "", oracleText, faces, rulings, scryfallUrl: typeof card.scryfall_uri === "string" ? card.scryfall_uri : null, gathererUrl: typeof card.related_uris?.gatherer === "string" ? card.related_uris.gatherer : null, retrievedAt: new Date().toISOString() };
  };
}

// Commander Spellbook is a community-maintained combo catalogue. It is used
// only as a separately labelled supplement to Oracle text and official rules.
export function createCardInteractionLookup(fetchImpl = fetch, { timeoutMs = COMMANDER_LOOKUP_TIMEOUT_MS } = {}) {
  return async (rawFirst, rawSecond) => {
    const first = normalizeCardName(rawFirst);
    const second = normalizeCardName(rawSecond);
    const query = `card:"${first.replaceAll('"', '\\"')}" card:"${second.replaceAll('"', '\\"')}"`;
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`https://backend.commanderspellbook.com/variants/?q=${encodeURIComponent(query)}&limit=3`, { signal: abort.signal, headers: { accept: "application/json", "user-agent": "Fivefold Arc Pod Counter/0.1 (player-requested combo lookup)" } });
      if (!response.ok) throw new Error("Combo lookup unavailable");
      const payload = await response.json();
      const combos = Array.isArray(payload.results) ? payload.results.slice(0, 3).map((variant) => ({
        id: String(variant.id || ""),
        description: String(variant.description || ""),
        result: Array.isArray(variant.produces) ? variant.produces.map((item) => String(item.feature?.name || "")).filter(Boolean) : [],
        prerequisites: [String(variant.easyPrerequisites || ""), String(variant.notablePrerequisites || ""), ...(Array.isArray(variant.requires) ? variant.requires.map((item) => String(item.template?.name || "")).filter(Boolean) : []), ...(Array.isArray(variant.uses) ? variant.uses.map((item) => String(item.battlefieldCardState || "")).filter(Boolean) : [])].filter(Boolean),
        sourceUrl: variant.id ? `https://backend.commanderspellbook.com/variants/${encodeURIComponent(variant.id)}/` : "https://commanderspellbook.com/",
      })).filter((combo) => combo.id && combo.description) : [];
      return { source: "Commander Spellbook", sourceUrl: "https://commanderspellbook.com/", combos, retrievedAt: new Date().toISOString() };
    } catch {
      return { source: "Commander Spellbook", sourceUrl: "https://commanderspellbook.com/", combos: [], retrievedAt: new Date().toISOString(), unavailable: true };
    } finally { clearTimeout(timeout); }
  };
}

const ELIMINATION_UNDO_MS = 15_000;
const ELIMINATION_RESTORE_FIELDS = ['counters', 'commanderDamageReceived', 'alternateElimination', 'counterTotals', 'matchMoment'];
function eliminationState(seat) {
  return structuredClone(Object.fromEntries(ELIMINATION_RESTORE_FIELDS.map(key => [key, seat[key]])));
}
function resumePendingFinish(room, now) {
  const pending = room.pendingFinish;
  room.pendingFinish = null;
  if (!pending?.pausedByFinish) return;
  const pausedFor = Math.max(0, now - pending.startedAt);
  room.turn = { ...room.turn, pausedAt: null,
    pausedDurationMs: (room.turn.pausedDurationMs || 0) + pausedFor,
    gameStartedAt: room.turn.gameStartedAt + pausedFor,
    turnStartedAt: room.turn.turnStartedAt + pausedFor,
    roundEndsAt: room.turn.roundEndsAt == null ? null : room.turn.roundEndsAt + pausedFor };
}
function recordLastPlayerStanding(room, now, decisiveAlternateReason = null) {
  if (!room.turn.gameStarted || room.gameResult) return;
  const claimedSeats = gameSeats(room);
  if (claimedSeats.length < 2) return;
  const survivors = claimedSeats.filter((seat) => !seatIsEliminated(seat));
  const eliminated = claimedSeats.filter(seatIsEliminated).map((seat) => seat.seatId);
  room.automaticEliminationOrder ||= [];
  for (const seatId of eliminated) if (!room.automaticEliminationOrder.includes(seatId)) room.automaticEliminationOrder.push(seatId);
  if (survivors.length !== 1) { if (room.pendingFinish) resumePendingFinish(room, now); return; }
  if (!room.pendingFinish) {
    const expiresAt = Math.max(now, ...claimedSeats.map(seat => seat.eliminationUndo?.expiresAt || 0));
    room.pendingFinish = { winnerSeatId: survivors[0].seatId, expiresAt: expiresAt > now ? expiresAt : now + ELIMINATION_UNDO_MS,
      startedAt: now, gameId: room.gameId, pausedByFinish: room.turn.pausedAt == null,
      result: { winnerSeatId: survivors[0].seatId, reason: 'last_player_standing', finishingOrder: [survivors[0].seatId, ...room.automaticEliminationOrder.toReversed()], ...(decisiveAlternateReason ? { decisiveAlternateReason } : {}), decidedAt: now } };
    if (room.pendingFinish.pausedByFinish) room.turn = { ...room.turn, pausedAt: now };
  }
}
function gameSeats(room) {
  const ids = Array.isArray(room.lifecycle?.seatIds) ? room.lifecycle.seatIds : null;
  if (!ids) return room.seats.filter((seat) => seat.claimed);
  // Lifecycle order is the physical clockwise table order. Seat ownership is
  // still stable, so moving a person never transfers their account or deck.
  return ids.map((seatId) => room.seats[seatId]).filter((seat) => seat?.claimed);
}
function refreshNextGameStarter(room, { rosterChanged = false } = {}) {
  if (room.lifecycle?.status !== 'intermission') return;
  const seatIds = gameSeats(room).map(seat => seat.seatId);
  // Old intermissions saved only the already-selected next starter. Retain it
  // as an override; the overwritten previous starter cannot be reconstructed.
  const anchor = room.lifecycle.nextGameStarter || {
    previousStarterSeatId: null, previousSeatIds: seatIds,
    overrideSeatId: room.turn.startingPlayerSeatId ?? room.turn.activeSeatId,
  };
  const { selectedSeatId, ...policy } = nextGameStarterPolicy({ ...anchor, seatIds });
  room.lifecycle.nextGameStarter = policy;
  if (rosterChanged && room.turn.startingPlayerRoll?.status === 'rolling') room.turn.startingPlayerRoll = null;
  if (room.turn.startingPlayerRoll?.status !== 'rolling') room.turn = { ...room.turn, activeSeatId: selectedSeatId, startingPlayerSeatId: selectedSeatId };
}
function crossesStartingSeat(room, fromSeatId, toSeatId) {
  const ids = gameSeats(room).map(seat => seat.seatId);
  const start = Math.max(0, ids.indexOf(room.turn.startingPlayerSeatId));
  const position = id => (ids.indexOf(id) - start + ids.length) % ids.length;
  return position(toSeatId) <= position(fromSeatId) ? 1 : 0;
}

function advancePastEliminatedActiveSeat(room, now) {
  if (!room.turn.gameStarted || room.gameResult || room.pendingFinish || !seatIsEliminated(room.seats[room.turn.activeSeatId])) return null;
  const tableSeats = gameSeats(room);
  const livingSeats = tableSeats.filter((seat) => !seatIsEliminated(seat));
  if (!livingSeats.length) return null;
  const fromSeatId = room.turn.activeSeatId;
  const currentIndex = tableSeats.findIndex((seat) => seat.seatId === fromSeatId);
  const nextSeat = Array.from({ length: tableSeats.length }, (_, offset) => tableSeats[(currentIndex + offset + 1) % tableSeats.length])
    .find((seat) => livingSeats.includes(seat));
  const toSeatId = (nextSeat || livingSeats[0]).seatId;
  const turnLengthMs = Math.max(0, now - (room.turn.turnStartedAt ?? now));
  room.turn = {
    ...room.turn,
    activeSeatId: toSeatId,
    turnStartedAt: now,
    momentTurnKey: room.ledgerSequence + 1,
    turnNumber: (room.turn.turnNumber || 1) + crossesStartingSeat(room, fromSeatId, toSeatId),
    lastHandoff: { fromSeatId, toSeatId, handedOffAt: now, turnLengthMs, automatic: true },
  };
  recordTurnMoment(room.seats[fromSeatId], turnLengthMs);
  const undoMoment = room.seats[fromSeatId].eliminationUndo?.before.matchMoment;
  if (undoMoment) {
    // A nonfinal undo keeps the handoff and the next player's actions.
    // Its completed-turn accounting must therefore survive too.
    for (const key of ['turnCount', 'totalTurnMs', 'turnsAfterReclaim']) undoMoment[key] = room.seats[fromSeatId].matchMoment[key];
  }
  return room.turn.lastHandoff;
}
function resetSeatForNextGame(seat, startingLife) {
  seat.eliminationUndo = null;
  seat.counters = { life: startingLife, radiation: 0, poison: 0, energy: 0, generic: 0 };
  seat.counterTotals = { poison: 0 };
  seat.alternateElimination = null;
  seat.matchMoment = blankMatchMoment(startingLife);
  seat.commanderDamageReceived = Object.fromEntries(Object.keys(seat.commanderDamageReceived).map((sourceId) => [sourceId, 0]));
  seat.commanderCastCounts = Object.fromEntries(Object.keys(seat.commanderCastCounts).map((sourceId) => [sourceId, 0]));
}
function feedbackPromptSeatId(room) { const seats = room.seats.filter(seat => seat.claimed); if (!room.gameResult || !seats.length) return null; const value = [...room.gameId].reduce((total, character) => total + character.codePointAt(0), 0); return value % 3 ? null : seats[value % seats.length].seatId; }

export class RoomService {
  constructor({
    now = () => Date.now(),
    roomTtlMs = 6 * 60 * 60 * 1000,
    connectionTtlMs = 90 * 1000,
    sseKeepaliveMs = SSE_KEEPALIVE_MS,
    ledger = new NullPlaytestLedger(),
    productMeasurement = new ProductMeasurement(),
    tableDeviceActivity = new TableDeviceActivity(),
    autoRecoverRooms = false,
    completionEvidenceEnabled = false,
    startingCommanderEvidenceFor: resolveStartingCommanders = startingCommanderEvidenceFor,
    setTimeoutImpl = setTimeout,
    clearTimeoutImpl = clearTimeout,
  } = {}) {
    this.now = now;
    this.roomTtlMs = roomTtlMs;
    this.connectionTtlMs = connectionTtlMs;
    this.rooms = new Map();
    this.connections = new Map();
    this.ledger = ledger;
    this.productMeasurement = productMeasurement;
    this.tableDeviceActivity = tableDeviceActivity;
    this.autoRecoverRooms = autoRecoverRooms;
    this.completionEvidenceEnabled = completionEvidenceEnabled;
    this.startingCommanderEvidenceFor = resolveStartingCommanders;
    this.recoveryLoads = new Map();
    this.sseKeepaliveMs = sseKeepaliveMs;
    this.streamKeepalives = new Map();
    this.eliminationTimers = new Map();
    this.setTimeoutImpl = setTimeoutImpl;
    this.clearTimeoutImpl = clearTimeoutImpl;
  }

  createConnection(input = {}) {
    this.sweep();
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw Object.assign(new Error("Connection input must be an object"), { status: 400, code: "INVALID_INPUT" });
    }
    const connectionId = opaque();
    this.connections.set(connectionId, {
      connectionId,
      supportedTableProtocols: supportedTableProtocols(input.supportedTableProtocols),
      tableDeviceId: normalizedTableDeviceId(input.tableDeviceId),
      seatKey: null,
      lastSeen: this.now(),
      streams: new Set(),
    });
    return { connectionId, expiresInMs: this.connectionTtlMs };
  }

  requireCompatibleTableProtocol(connection, protocolVersion) {
    if (connection.supportedTableProtocols.includes(protocolVersion)) return;
    throw Object.assign(new Error("Update this phone before playing this table"), { status: 409, code: "TABLE_PROTOCOL_INCOMPATIBLE" });
  }

  getConnection(connectionId, { touch = true } = {}) {
    const connection = typeof connectionId === "string" ? this.connections.get(connectionId) : null;
    if (!connection || this.now() - connection.lastSeen > this.connectionTtlMs) {
      if (connection) this.expireConnection(connection);
      throw Object.assign(new Error("Create a new connection and reclaim the seat"), { status: 401, code: "CONNECTION_EXPIRED" });
    }
    if (touch) connection.lastSeen = this.now();
    return connection;
  }

  heartbeat(connectionId) {
    const connection = this.getConnection(connectionId);
    return { ok: true, expiresInMs: this.connectionTtlMs };
  }

  makeJoinCode() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const bytes = randomBytes(6);
      let code = "";
      for (const byte of bytes) code += JOIN_ALPHABET[byte % JOIN_ALPHABET.length];
      if (!this.rooms.has(code)) return code;
    }
    throw Object.assign(new Error("Could not allocate a room code"), { status: 503, code: "CODE_SPACE_BUSY" });
  }

  createRoom(connectionId, input = {}, { earnedTableSkinName } = {}) {
    const connection = this.getConnection(connectionId);
    const operationId = input.operationId;
    if (operationId !== undefined && (typeof operationId !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(operationId))) {
      throw Object.assign(new Error("operationId must be a client-generated opaque identifier"), { status: 400, code: "INVALID_INPUT" });
    }
    const previous = connection.createdRoom;
    if (connection.seatKey && (!operationId || previous?.operationId !== operationId)) throw Object.assign(new Error("One connection may own only one seat"), { status: 409, code: "CONNECTION_HAS_SEAT" });
    const protocolVersion = connection.supportedTableProtocols.includes(CURRENT_TABLE_PROTOCOL_VERSION) ? CURRENT_TABLE_PROTOCOL_VERSION : LEGACY_TABLE_PROTOCOL_VERSION;
    this.requireCompatibleTableProtocol(connection, protocolVersion);
    const gameFormat = normalizeGameFormat(input.gameFormat);
    const playerCount = asInteger(input.playerCount, "playerCount", 2, 8);
    const seatCapacity = input.seatCapacity === undefined ? playerCount : asInteger(input.seatCapacity, "seatCapacity", playerCount, 8);
    const startingLife = asInteger(input.startingLife, "startingLife", gameFormat === "custom" ? 1 : 20, gameFormat === "custom" ? 999 : 40);
    if (gameFormat !== "custom" && ![20, 30, 40].includes(startingLife)) throw Object.assign(new Error("startingLife must be 20, 30, or 40"), { status: 400, code: "INVALID_INPUT" });
    const commanderCount = normalizeCommanderCount(input.commanderCount);
    const commanderNames = normalizeCommanderNames(input.commanderNames, commanderCount);
    const commanderColors = normalizeCommanderColors(input.commanderColors, commanderCount);
    const roundLimitMinutes = normalizeRoundLimitMinutes(input.roundLimitMinutes);
    const name = normalizeName(input.name, "P1");
    const tableSkinId = /^[A-Za-z0-9_-]{1,80}$/.test(String(input.tableSkinId || '')) ? String(input.tableSkinId) : null;
    const fingerprint = operationId ? createHash("sha256").update(JSON.stringify({ playerCount, seatCapacity, startingLife, gameFormat,
      commanderCount, commanderNames, commanderColors: commanderColors.map(colors => colors.toSorted()), roundLimitMinutes, name, tableSkinId })).digest("hex") : null;
    if (operationId && previous?.operationId === operationId) {
      if (previous.fingerprint !== fingerprint) throw Object.assign(new Error("Use a new creation identifier after changing the table setup"), { status: 409, code: "ROOM_CREATE_RETRY_CONFLICT" });
      const room = this.rooms.get(previous.code), seat = room?.seats[0];
      if (!room || connection.seatKey !== `${previous.code}:0` || !seat?.claimed || seat.ownerConnectionId !== connectionId || !tokenMatches(previous.reclaimToken, seat.tokenHash)) {
        throw Object.assign(new Error("That creation can no longer be recovered on this connection"), { status: 409, code: "ROOM_CREATE_RETRY_UNAVAILABLE" });
      }
      return { snapshot: this.snapshot(room), seatId: 0, reclaimToken: previous.reclaimToken, hostRecoveryKey: previous.hostRecoveryKey };
    }
    const startedAt = this.now();
    const code = this.makeJoinCode();
    const reclaimToken = opaque(32);
    const hostRecoveryKey = opaque(32);
    const seats = Array.from({ length: seatCapacity }, (_, seatId) => ({
      seatId,
      name: seatId === 0 ? name : `P${seatId + 1}`,
      claimed: seatId === 0,
      ownerConnectionId: seatId === 0 ? connectionId : null,
      tokenHash: seatId === 0 ? tokenHash(reclaimToken) : null,
      recentOperationIds: new Map(),
      commanderCount: seatId === 0 ? commanderCount : 1,
      commanderNames: seatId === 0 ? commanderNames : [""],
      commanderColors: seatId === 0 ? commanderColors : [[]],
      counters: { life: startingLife, radiation: 0, poison: 0, energy: 0, generic: 0 }, counterTotals: { poison: 0 }, alternateElimination: null,
      commanderDamageReceived: {},
      commanderCastCounts: {},
      matchMoment: blankMatchMoment(startingLife),
    }));
    const room = {
      code,
      version: 1,
      protocolVersion,
      createdAt: startedAt,
      lastActiveAt: startedAt,
      hostSeatId: 0,
      // playerCount remains the seat capacity for older clients. The planned
      // first-game count is informational; gameplay always uses the roster.
      config: { playerCount: seatCapacity, expectedPlayerCount: playerCount, seatCapacity, startingLife, gameFormat, roundLimitMinutes, tableSkinId,
        ...(earnedTableSkinName ? { earnedTableSkinName } : {}) },
      lastCoinToss: null,
      gameResult: null,
      // The table, not an individual phone, owns which seats are in a game.
      // This keeps a finished match intact while its players prepare the next.
      lifecycle: { status: "lobby", seatIds: [0], readySeatIds: [], seatOrderConfirmed: false },
      lastGameWinnerSeatId: null,
      completedGames: [],
      sessionKind: "standard",
      turn: {
        activeSeatId: 0,
        gameStarted: false,
        gameStartedAt: null,
        turnStartedAt: null,
        turnNumber: 0,
        roundEndsAt: null,
        startingPlayerSeatId: null,
        startingPlayerRoll: null,
        lastHandoff: null,
        trackingEnabled: true,
        cueMode: "off",
        pausedAt: null,
        pausedDurationMs: 0,
      },
      seats,
      playtestNotes: [],
      recentAccoladeCategories: {},
      gameAccolades: null,
      gameId: opaque(12),
      ledgerSequence: 0,
      ledgerLastCheckpointAt: startedAt,
      ledgerCompletedAt: null,
      hostRecoveryKeyHash: tokenHash(hostRecoveryKey),
    };
    synchronizeCommanderState(room);
    this.rooms.set(code, room);
    this.recordLedger(room, "room_created", 0, { playerCount, seatCapacity, startingLife, gameFormat });
    this.productMeasurement.record({ event: "pod_creation_succeeded" });
    this.tableDeviceActivity.record(connection.tableDeviceId);
    connection.seatKey = `${code}:0`;
    // One bounded, expiring connection owns these retry credentials. They are
    // intentionally absent from room snapshots, recovery storage, and logs.
    if (operationId) connection.createdRoom = { operationId, fingerprint, code, reclaimToken, hostRecoveryKey };
    return { snapshot: this.snapshot(room), seatId: 0, reclaimToken, hostRecoveryKey };
  }

  room(code) {
    const room = this.rooms.get(String(code || "").toUpperCase());
    if (!room) throw Object.assign(new Error("Room not found or expired"), { status: 404, code: "ROOM_NOT_FOUND" });
    this.finishExpiredElimination(room);
    room.lastActiveAt = this.now();
    return room;
  }

  snapshot(room) {
    const sources = commanderSources(room);
    const { roundAdvance, countedAfterReclaim, previousMomentTurnKey, ...lastHandoff } = room.turn.lastHandoff || {};
    return {
      code: room.code,
      version: room.version,
      lifeEpoch: lifeEpoch(room),
      protocolVersion: room.protocolVersion,
      hostSeatId: room.hostSeatId,
      config: { ...room.config },
      lastCoinToss: room.lastCoinToss ? { ...room.lastCoinToss } : null,
      gameResult: room.gameResult ? { ...room.gameResult } : null,
      pendingFinish: room.pendingFinish ? { winnerSeatId: room.pendingFinish.winnerSeatId, expiresAt: room.pendingFinish.expiresAt } : null,
      completedGameId: room.gameResult ? room.gameId : null,
      completedGameEligible: Boolean(room.gameResult && room.completedGames?.some(game => game.gameId === room.gameId && game.sessionKind === "standard")),
      lifecycle: { status: room.lifecycle?.status || (room.turn.gameStarted ? "playing" : "lobby"), seatIds: [...(room.lifecycle?.seatIds || room.seats.filter((seat) => seat.claimed).map((seat) => seat.seatId))], readySeatIds: [...(room.lifecycle?.readySeatIds || [])], seatOrderConfirmed: room.lifecycle?.seatOrderConfirmed === true, nextGameStarter: room.lifecycle?.nextGameStarter ? { ...room.lifecycle.nextGameStarter, previousSeatIds: [...room.lifecycle.nextGameStarter.previousSeatIds], departedSeatIds: [...room.lifecycle.nextGameStarter.departedSeatIds] } : null },
      lastGameWinnerSeatId: Number.isInteger(room.lastGameWinnerSeatId) ? room.lastGameWinnerSeatId : null,
      feedbackPromptSeatId: feedbackPromptSeatId(room),
      sessionKind: room.sessionKind || "standard",
      turn: {
        activeSeatId: room.turn.activeSeatId,
        gameStarted: room.turn.gameStarted,
        gameStartedAt: room.turn.gameStartedAt,
        turnStartedAt: room.turn.turnStartedAt,
        turnNumber: room.turn.turnNumber || 0,
        roundEndsAt: room.turn.roundEndsAt,
        startingPlayerSeatId: room.turn.startingPlayerSeatId,
        startingPlayerRoll: room.turn.startingPlayerRoll ? {
          ...room.turn.startingPlayerRoll,
          rounds: room.turn.startingPlayerRoll.rounds.map((round) => ({
            rolls: round.rolls.map((roll) => ({ ...roll })),
            contenderSeatIds: [...round.contenderSeatIds],
            ...(round.tiedSeatIds ? { tiedSeatIds: [...round.tiedSeatIds] } : {}),
          })),
        } : null,
        lastHandoff: room.turn.lastHandoff ? lastHandoff : null,
        trackingEnabled: room.turn.trackingEnabled !== false,
        cueMode: ["sound", "vibrate", "both"].includes(room.turn.cueMode) ? room.turn.cueMode : "off",
        pausedAt: room.turn.pausedAt ?? null,
        pausedDurationMs: room.turn.pausedDurationMs ?? 0,
      },
      commanderSources: sources,
      seats: room.seats.map(({ seatId, name, claimed, ownerConnectionId, commanderCount, commanderNames, commanderColors, counters, counterTotals, commanderDamageReceived, commanderCastCounts, alternateElimination }) => ({
        seatId,
        name,
        claimed,
        connected: Boolean(ownerConnectionId),
        commanderCount,
        commanderNames: [...commanderNames],
        commanderColors: commanderColors.map((colors) => [...colors]),
        counters: { ...counters },
        counterTotals: { poison: counterTotals?.poison || 0 },
        commanderDamageReceived: { ...commanderDamageReceived },
        commanderCastCounts: { ...commanderCastCounts },
        alternateElimination: alternateElimination ? { ...alternateElimination } : null,
        nextCommanderTax: Object.fromEntries(
          Object.entries(commanderCastCounts).map(([sourceId, castCount]) => [sourceId, castCount * 2]),
        ),
        eliminationUndo: room.seats[seatId].eliminationUndo?.gameId === room.gameId && room.seats[seatId].eliminationUndo.expiresAt > this.now() && !room.gameResult
          ? { id: room.seats[seatId].eliminationUndo.id, expiresAt: room.seats[seatId].eliminationUndo.expiresAt } : null,
      })),
    };
  }

  recordLedger(room, type, actorSeatId, detail = {}) {
    const at = this.now();
    const event = { gameId: room.gameId, roomCode: room.code, sequence: ++room.ledgerSequence, at, type, actorSeatId, ...detail };
    // This record is deliberately server-private: it contains only hashes of
    // credentials, never the reclaim or host recovery secrets themselves.
    const recovery = this.recoveryRecord(room, at);
    let checkpoint;
    if (event.sequence % 25 === 0 || at - room.ledgerLastCheckpointAt >= 60_000) {
      checkpoint = { gameId: room.gameId, roomCode: room.code, sequence: event.sequence, at, recap: recapFromRoom(room, at), snapshot: this.snapshot(room) };
      room.ledgerLastCheckpointAt = at;
    }
    if (typeof this.ledger.recordWithRecovery === 'function') this.ledger.recordWithRecovery(event, recovery, checkpoint);
    else {
      this.ledger.record(event);
      this.ledger.recovery(recovery);
      if (checkpoint) this.ledger.checkpoint(checkpoint);
    }
  }

  completePlaytest(room, completedAt, { incomplete = false } = {}) {
    if (room.ledgerCompletedAt != null) return;
    room.ledgerCompletedAt = completedAt;
    const recap = { ...recapFromRoom(room, completedAt), notes: room.playtestNotes.map(note => ({ ...note })), incomplete };
    let frozenCompletion;
    if (!incomplete && room.gameResult && room.turn.gameStarted) {
      const starters = gameSeats(room);
      const sessionKind = room.turn.startedAsDevelopment || room.sessionKind === "development" ? "development" : "standard";
      for (const seat of starters) {
        seat.matchMoment ||= blankMatchMoment(room.config.startingLife);
        if (sessionKind === "standard") seat.completedGamesAtTable = (seat.completedGamesAtTable ?? 0) + 1;
        seat.matchMoment.tableGameNumber = seat.completedGamesAtTable ?? 0;
      }
      const context = {
        durationMs: activeGameDurationMs(room.turn, completedAt),
        startingSeatId: room.turn.startingPlayerSeatId,
        gameFormat: room.config.gameFormat,
        finishReason: room.gameResult.reason,
        finishingOrder: room.gameResult.finishingOrder,
        everyStarterTwoTurns: starters.every(seat => (seat.matchMoment.turnCount || 0) >= 2),
        eliminatedSeatIds: starters.filter(seatIsEliminated).map(seat => seat.seatId),
      };
      room.recentAccoladeCategories ||= {};
      const decisions = tableMatchMomentDecisions({ seats: starters, winnerSeatId: room.gameResult.winnerSeatId, winnerSeatIds: room.gameResult.winnerSeatIds, seed: room.gameId, recentCategoriesBySeat: room.recentAccoladeCategories, context });
      const finished = {
        gameId: room.gameId,
        ...(this.completionEvidenceEnabled ? { source: sourceFromRoom(room, starters, completedAt, sessionKind) } : {}),
        startedAt: room.turn.originalGameStartedAt ?? room.turn.gameStartedAt,
        completedAt,
        sessionKind,
        seats: Object.fromEntries(starters.map(seat => {
          const { moment, alternatives } = decisions.get(seat.seatId);
          return [seat.seatId, {
            ownerHash: encodedHash(seat.tokenHash),
            game: this.completedGameFacts(room, seat, starters, context),
            moments: [moment, ...alternatives],
          }];
        })),
      };
      frozenCompletion = finished;
      if (finished.source) recap._competitionSource = { digest: sourceDigest(finished.source), source: finished.source };
      room.completedGames = [...(room.completedGames || []), finished].slice(-RECENT_COMPLETED_GAMES);
      room.gameAccolades = Object.fromEntries([...decisions].map(([seatId, decision]) => [seatId, decision.moment]));
      if (sessionKind === "standard") {
        for (const [seatId, { moment }] of decisions) {
          room.recentAccoladeCategories[seatId] = [moment.id, ...(room.recentAccoladeCategories[seatId] || [])].slice(0, RECENT_ACCOLADE_LIMIT);
        }
      }
      recap.accolades = starters.map(seat => {
        const { moment, eligibleCategories, selectionReason } = decisions.get(seat.seatId);
        return { seatId: seat.seatId, name: seat.name, moment, eligibleCategories, selectionReason };
      });
      recap.accoladeCounts = recap.accolades.reduce((counts, { moment }) => {
        if (moment.id) counts[moment.category] = (counts[moment.category] || 0) + 1;
        return counts;
      }, {});
      // Exact repair payload for a crash after recovery but before archive PUT.
      // It has no competition membership; snapshots never serialize this cache.
      if (finished.source) finished.archiveRecap = structuredClone(recap);
      // The result event precedes finalization, so also persist the frozen evidence.
      this.ledger.recovery(this.recoveryRecord(room, completedAt));
    }
    const archived = this.ledger.complete(recap);
    if (frozenCompletion?.source) {
      // Keep exact repair evidence only until its existing archive write is durable.
      // This callback performs no I/O and is never awaited by a counter mutation.
      void Promise.resolve(archived).then(ack => { if (ack?.archived) delete frozenCompletion.archiveRecap; }, () => {});
    }
  }

  recordCompletion(room) {
    if (!room.gameResult) return;
    this.completePlaytest(room, room.gameResult.decidedAt);
  }

  requireNoPendingFinish(room) {
    if (room.pendingFinish) throw Object.assign(new Error('Wait for the elimination undo window to finish.'), { status: 409, code: 'FINISH_PENDING', snapshot: this.snapshot(room) });
  }

  rememberElimination(room, seat, before, wasEliminated) {
    seat.eliminationUndo = !wasEliminated && room.turn.gameStarted && !room.gameResult && seatIsEliminated(seat)
      ? { id: opaque(12), gameId: room.gameId, expiresAt: this.now() + ELIMINATION_UNDO_MS, before } : null;
  }

  schedulePendingFinish(room) {
    const previous = this.eliminationTimers.get(room.code);
    if (previous !== undefined) this.clearTimeoutImpl(previous);
    this.eliminationTimers.delete(room.code);
    const pending = room.pendingFinish;
    if (!pending) return;
    const timer = this.setTimeoutImpl(() => {
      if (this.rooms.get(room.code) !== room || room.pendingFinish !== pending) return;
      this.eliminationTimers.delete(room.code);
      if (!this.finishExpiredElimination(room)) this.schedulePendingFinish(room);
    }, Math.max(0, pending.expiresAt - this.now()));
    timer?.unref?.();
    this.eliminationTimers.set(room.code, timer);
  }

  finishExpiredElimination(room) {
    const pending = room.pendingFinish;
    if (!pending || pending.expiresAt > this.now()) return false;
    const timer = this.eliminationTimers.get(room.code);
    if (timer !== undefined) this.clearTimeoutImpl(timer);
    this.eliminationTimers.delete(room.code);
    const survivors = gameSeats(room).filter(seat => !seatIsEliminated(seat));
    if (pending.gameId !== room.gameId || room.gameResult || survivors.length !== 1 || survivors[0].seatId !== pending.winnerSeatId) {
      resumePendingFinish(room, this.now()); return false;
    }
    room.pendingFinish = null;
    room.gameResult = { ...pending.result };
    room.lifecycle.status = 'complete';
    for (const seat of room.seats) seat.eliminationUndo = null;
    room.version++;
    this.recordLedger(room, 'elimination_undo_window_expired', pending.winnerSeatId, {});
    this.recordCompletion(room); this.broadcast(room);
    return true;
  }

  clearEliminationTimers() {
    for (const timer of this.eliminationTimers.values()) this.clearTimeoutImpl(timer);
    this.eliminationTimers.clear();
  }

  undoElimination(code, connectionId, input = {}) {
    const room = this.room(code), { seat, seatId } = this.requireOwner(room, connectionId);
    const undo = seat.eliminationUndo;
    if (!undo || undo.id !== input.eliminationId || undo.gameId !== room.gameId || undo.expiresAt <= this.now() || room.gameResult || !seatIsEliminated(seat)) {
      throw Object.assign(new Error('This elimination can no longer be undone.'), { status: 409, code: 'ELIMINATION_UNDO_UNAVAILABLE', snapshot: this.snapshot(room) });
    }
    if (input.baseVersion !== room.version) throw Object.assign(new Error('The table changed. Review the latest state and try again.'), { status: 409, code: 'VERSION_CONFLICT', snapshot: this.snapshot(room) });
    for (const key of ELIMINATION_RESTORE_FIELDS) seat[key] = structuredClone(undo.before[key]);
    seat.eliminationUndo = null;
    room.automaticEliminationOrder = (room.automaticEliminationOrder || []).filter(id => id !== seatId);
    recordLastPlayerStanding(room, this.now());
    const automaticHandoff = advancePastEliminatedActiveSeat(room, this.now());
    this.schedulePendingFinish(room);
    room.version++;
    this.recordLedger(room, 'elimination_undone', seatId, { eliminationId: undo.id });
    if (automaticHandoff) this.recordLedger(room, 'turn_auto_advanced_after_elimination', seatId, automaticHandoff);
    this.broadcast(room); return { snapshot: this.snapshot(room) };
  }

  listPlaytestNotes(code, connectionId) {
    const room = this.room(code); this.requireOwner(room, connectionId);
    return { notes: room.playtestNotes.map((note) => ({ ...note })), gameId: room.gameId };
  }

  addPlaytestNote(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (typeof input.text !== "string") throw Object.assign(new Error("A note must be text"), { status: 400, code: "INVALID_INPUT" });
    const text = input.text.normalize("NFC").trim().replace(/\s+/gu, " ");
    if (!text || Array.from(text).length > 500 || /[\p{Cc}\p{Cf}]/u.test(text)) throw Object.assign(new Error("Notes must contain 1 to 500 printable characters"), { status: 400, code: "INVALID_INPUT" });
    const note = { noteId: opaque(12), gameId: room.gameId, roomCode: room.code, authorSeatId: seatId, authorName: room.seats[seatId].name, createdAt: this.now(), text };
    room.playtestNotes.push(note); this.ledger.note(note); this.recordLedger(room, "playtest_note_added", seatId, { noteId: note.noteId }); this.broadcast(room);
    return { note: { ...note } };
  }

  playtestRecap(code, connectionId) {
    const room = this.room(code); const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host may view the playtest recap"), { status: 403, code: "HOST_ONLY" });
    return { recap: { ...recapFromRoom(room, this.now()), notes: room.playtestNotes.map((note) => ({ ...note })) } };
  }

  completedSeat(code, connectionId, gameId) {
    const room = this.room(code);
    const { seat } = this.requireOwner(room, connectionId);
    const completed = room.completedGames?.find(game => game.gameId === gameId);
    if (!completed) throw Object.assign(new Error("This completed game is no longer available to save"), { status: 409, code: "COMPLETION_UNAVAILABLE" });
    const record = completed.seats?.[seat.seatId];
    if (!record || !seat.tokenHash || record.ownerHash !== encodedHash(seat.tokenHash)) {
      throw Object.assign(new Error("Only a participating seat can use this result"), { status: 403, code: "NOT_COMPLETED_SEAT" });
    }
    return {
      gameId, seatId: seat.seatId, tableIdentity: encodedHash(room.hostRecoveryKeyHash),
      startedAt: completed.startedAt, completedAt: completed.completedAt,
      sessionKind: completed.sessionKind, game: record.game, moments: record.moments,
    };
  }

  personalMatchMoment(code, connectionId, recentAccoladeIds = [], gameId) {
    const room = this.room(code);
    const { seat } = this.requireOwner(room, connectionId);
    if (!gameId && !room.gameResult) throw Object.assign(new Error("A match moment is available after the game ends"), { status: 409, code: "GAME_NOT_COMPLETE" });
    const requested = gameId || room.gameId;
    if (!room.completedGames?.some(game => game.gameId === requested) && room.gameResult && requested === room.gameId) {
      // Older recovered results have no frozen seat evidence. The existing room card is display-only.
      return { moment: room.gameAccolades?.[seat.seatId] || null };
    }
    const { game, moments } = this.completedSeat(code, connectionId, requested);
    return {
      moment: chooseMatchMoment(moments, recentAccoladeIds),
      counterTotals: game.counterTotals,
      achievementFacts: game.achievementFacts,
    };
  }

  completedGameFacts(room, seat, starters, context) {
    const matchMoment = seat.matchMoment;
    const damageBySource = matchMoment.commanderDamageBySource || {};
    const opposingIds = new Set(starters.filter(item => item.seatId !== seat.seatId).map(item => item.seatId));
    const sourceIds = room.turn.startingCommanderSourceIds || commanderSources(room).map(source => source.id);
    const isOpposing = id => opposingIds.has(Number(id.split("-")[1]));
    const opposingCommanderSourceIds = sourceIds.filter(isOpposing);
    const millEliminations = starters.filter(item => item.alternateElimination?.reason === "milled_out").length;
    const tied = room.gameResult.reason === 'agreed_tie' && room.gameResult.tiedSeatIds.includes(seat.seatId);
    const won = room.gameResult.winnerSeatId === seat.seatId || Boolean(room.gameResult.winnerSeatIds?.includes(seat.seatId));
    const place = (room.gameResult.finishingOrder?.indexOf(seat.seatId) ?? -1) + 1;
    const trackedCommanderRounds = room.config.gameFormat === "commander" && room.turn.trackingEnabled && room.turn.roundTrackingComplete !== false;
    return {
      tableSize: starters.length,
      gameFormat: room.config.gameFormat,
      won,
      ...(tied ? { tied: true } : {}),
      place: place || null,
      outcomeDescription: tied ? (won ? 'Agreed tie · shared win' : 'Agreed tie') : room.gameResult.declarationDetail || null,
      commanderName: seat.commanderNames?.filter(Boolean).join(" / ") || null,
      ...(room.turn.startingCommanderEvidence?.[seat.seatId] ? { startingCommanderEvidence: structuredClone(room.turn.startingCommanderEvidence[seat.seatId]) } : {}),
      playedColors: [...new Set(seat.commanderColors?.flat() || [])],
      counterTotals: {
        poison: matchMoment.poisonGained || 0,
        energy: matchMoment.energyGained || 0,
        radiation: matchMoment.radiationGained || 0,
        commanderDamage: matchMoment.commanderDamageReceived || 0,
      },
      achievementFacts: {
        ...(matchMoment.lowestLife > 5 || matchMoment.lowestLife < matchMoment.startingLife ? { lowestLife: matchMoment.lowestLife } : {}),
        lifeGained: matchMoment.lifeGained || 0,
        lifeGainedAfterLow: matchMoment.lifeGainedAfterLow || 0,
        actionsAfterLow: matchMoment.actionsAfterLow || 0,
        largestLifeLossInTurn: matchMoment.largestLifeLossInTurn || 0,
        lifeAtLargestLossTurnStart: matchMoment.lifeAtLargestLossTurnStart || room.config.startingLife,
        lostHalfLifeInOneTurn: matchMoment.lostHalfLifeInOneTurn ? 1 : 0,
        lostAllLifeInOneTurn: matchMoment.lostAllLifeInOneTurn ? 1 : 0,
        wasMilledOut: seat.alternateElimination?.reason === "milled_out" ? 1 : 0,
        millEliminations,
        wonByFinalMillOut: won && room.gameResult.decisiveAlternateReason === "milled_out" ? 1 : 0,
        wonByDeclaredAlternateWin: won && room.gameResult.winCondition === "alternate_win" ? 1 : 0,
        playerCountAtStart: starters.length,
        turnCount: matchMoment.turnCount || 0,
        tableTurnNumber: trackedCommanderRounds ? room.turn.turnNumber || 0 : 0,
        durationMs: context.durationMs,
        commanderSourcesHit: Object.entries(damageBySource).filter(([id, damage]) => damage > 0 && isOpposing(id)).length,
        largestCommanderDamage: Math.max(0, ...Object.values(damageBySource)),
        everyOpponentCommanderAt10: starters.length >= 4 && opposingCommanderSourceIds.length >= 3 && opposingCommanderSourceIds.every(id => (damageBySource[id] || 0) >= 10) ? 1 : 0,
        everyOpponentCommanderAt18: starters.length >= 4 && opposingCommanderSourceIds.length >= 3 && opposingCommanderSourceIds.every(id => (damageBySource[id] || 0) >= 18) ? 1 : 0,
        handoffCount: starters.reduce((total, item) => total + (item.matchMoment.turnCount || 0), 0),
        everyStarterTwoTurns: context.everyStarterTwoTurns ? 1 : 0,
        everyStarterThreeTurns: starters.every(item => (item.matchMoment.turnCount || 0) >= 3) ? 1 : 0,
        reclaimedDuringGame: matchMoment.reclaimedDuringGame ? 1 : 0,
        actionsAfterReclaim: matchMoment.actionsAfterReclaim || 0,
        turnsAfterReclaim: matchMoment.turnsAfterReclaim || 0,
        tableGameNumber: matchMoment.tableGameNumber,
        usedLocalD20: matchMoment.usedLocalD20 ? 1 : 0,
      },
    };
  }

  async developerFieldTestInsights() {
    const tests = await this.ledger.listFieldTests();
    const recaps = await this.ledger.listArchive();
    const diagnostics = await this.ledger.listRecentDiagnostics(); const qualifiedGames = diagnostics.filter(game => game.sessionKind === "standard" && game.qualified);
    const quickFeedback = diagnostics.flatMap(game => (game.events || []).filter(event => event.type === "quick_feedback"));
    const countBy = (key) => tests.reduce((summary, test) => { const value = String(test[key] || "unknown"); summary[value] = (summary[value] || 0) + 1; return summary; }, {});
    const countGamesBy = (key) => qualifiedGames.reduce((summary, game) => { const value = String(game[key] || "unknown"); summary[value] = (summary[value] || 0) + 1; return summary; }, {});
    const issueCounts = tests.reduce((summary, test) => { for (const issue of test.issues || []) summary[issue] = (summary[issue] || 0) + 1; return summary; }, {});
    const average = (key) => tests.length ? Math.round(tests.reduce((total, test) => total + Math.max(0, Number(test[key]) || 0), 0) / tests.length) : 0;
    const qualifiedAverageDurationMs = qualifiedGames.length ? Math.round(qualifiedGames.reduce((total, game) => total + Math.max(0, Number(game.durationMs) || 0), 0) / qualifiedGames.length) : 0;
    return {
      qualifiedGameCount: qualifiedGames.length,
      averageQualifiedDurationMs: qualifiedAverageDurationMs,
      qualifiedPlayerCounts: countGamesBy("playerCount"),
      quickFeedback: quickFeedback.reduce((counts, event) => ({ ...counts, [event.response]: (counts[event.response] || 0) + 1 }), {}),
      fieldTestCount: tests.length,
      averageSetupMs: average("setupMs"),
      averageElapsedMs: average("elapsedMs"),
      playerCounts: countBy("playerCount"),
      deviceMix: countBy("deviceMix"),
      repeatUse: countBy("repeatUse"),
      disputes: countBy("dispute"),
      accoladeCounts: recaps.reduce((counts, recap) => Object.entries(recap.accoladeCounts || {}).reduce((next, [category, count]) => ({ ...next, [category]: (next[category] || 0) + Number(count || 0) }), counts), {}),
      accoladeReuse: recaps.reduce((counts, recap) => Object.entries(recap.accoladeCounts || {}).reduce((next, [category, count]) => Number(count) > 1 ? ({ ...next, [category]: (next[category] || 0) + Number(count) - 1 }) : next, counts), {}),
      friction: issueCounts,
    };
  }

  developerActivity() {
    this.sweep();
    const activeSeats = [...this.rooms.values()].flatMap((room) => room.seats.filter((seat) => seat.claimed && seat.ownerConnectionId && this.connections.has(seat.ownerConnectionId)));
    const activeRooms = [...this.rooms.values()].filter((room) => room.seats.some((seat) => seat.claimed && seat.ownerConnectionId && this.connections.has(seat.ownerConnectionId)));
    return {
      activePlayers: activeSeats.length,
      activeTables: activeRooms.length,
      playingTables: activeRooms.filter((room) => room.lifecycle?.status === "playing").length,
    };
  }

  claimSeat(code, connectionId, input = {}, { reclaimOnly = false } = {}) {
    const room = this.room(code);
    const connection = this.getConnection(connectionId);
    this.requireCompatibleTableProtocol(connection, room.protocolVersion);
    const seatId = asInteger(input.seatId, "seatId", 0, room.config.playerCount - 1);
    const seatKey = `${room.code}:${seatId}`;
    if (connection.seatKey && connection.seatKey !== seatKey) {
      throw Object.assign(new Error("One connection may own only one seat"), { status: 409, code: "CONNECTION_HAS_SEAT" });
    }
    const seat = room.seats[seatId];
    const wasClaimed = seat.claimed;
    let reclaimToken = input.reclaimToken;
    if (!seat.claimed) {
      if (reclaimOnly) throw Object.assign(new Error('That saved seat is no longer reserved'), { status: 403, code: 'RECLAIM_UNAVAILABLE' });
      if (["playing", "complete"].includes(room.lifecycle?.status)) {
        throw Object.assign(new Error("New seats can join during next-game setup, not while a game is active"), { status: 409, code: "GAME_IN_PROGRESS", snapshot: this.snapshot(room) });
      }
      const name = normalizeName(input.name, seat.name);
      const commanderCount = normalizeCommanderCount(input.commanderCount);
      const commanderNames = normalizeCommanderNames(input.commanderNames, commanderCount);
      const commanderColors = normalizeCommanderColors(input.commanderColors, commanderCount);
      reclaimToken = opaque(32);
      seat.claimed = true;
      seat.tokenHash = tokenHash(reclaimToken);
      seat.completedGamesAtTable = 0;
      delete room.recentAccoladeCategories?.[seat.seatId];
      seat.recentOperationIds = new Map();
      seat.name = name;
      seat.commanderCount = commanderCount;
      seat.commanderNames = commanderNames;
      seat.commanderColors = commanderColors;
    } else {
      if (!tokenMatches(reclaimToken, seat.tokenHash)) {
        throw Object.assign(new Error("That seat is reserved; its reclaim token is required"), { status: 403, code: "SEAT_RESERVED" });
      }
      const name = normalizeName(input.name, seat.name);
      if (input.commanderCount !== undefined && normalizeCommanderCount(input.commanderCount) !== seat.commanderCount) {
        throw Object.assign(new Error("A reclaim cannot change commanderCount; reclaim first, then use an exact-version owner mutation"), {
          status: 409,
          code: "COMMANDER_COUNT_MISMATCH",
          snapshot: this.snapshot(room),
        });
      }
      if (input.commanderNames !== undefined) seat.commanderNames = normalizeCommanderNames(input.commanderNames, seat.commanderCount, seat.commanderNames);
      if (input.commanderColors !== undefined) seat.commanderColors = normalizeCommanderColors(input.commanderColors, seat.commanderCount, seat.commanderColors);
      seat.name = name;
      if (room.turn.gameStarted && !room.gameResult) {
        seat.matchMoment.reclaimedDuringGame = true;
        seat.matchMoment.actionsAfterReclaim = 0;
        seat.matchMoment.turnsAfterReclaim = 0;
        // Undo reverses the eliminating action, not a subsequent legitimate reconnect.
        if (seat.eliminationUndo?.gameId === room.gameId && seat.eliminationUndo.before.matchMoment) {
          Object.assign(seat.eliminationUndo.before.matchMoment, { reclaimedDuringGame: true, actionsAfterReclaim: 0, turnsAfterReclaim: 0 });
        }
      }
      if (seat.ownerConnectionId && seat.ownerConnectionId !== connectionId) {
        const oldConnection = this.connections.get(seat.ownerConnectionId);
        if (oldConnection) {
          oldConnection.seatKey = null;
          this.closeStreams(oldConnection, "reclaimed");
        }
      }
    }
    seat.ownerConnectionId = connectionId;
    connection.seatKey = seatKey;
    if (!Number.isInteger(room.hostSeatId)) room.hostSeatId = seatId;
    synchronizeCommanderState(room);
    if (!wasClaimed && ["lobby", "intermission"].includes(room.lifecycle?.status) && !room.lifecycle.seatIds.includes(seatId)) {
      room.lifecycle.seatIds.push(seatId);
      // Match claimed seats before game one unless the host arranged the table.
      if (room.lifecycle.status === "lobby" && !room.lifecycle.seatOrderConfirmed) room.lifecycle.seatIds.sort((a, b) => a - b);
      // Completing the join flow means this player has supplied their seat
      // details and is part of the next game. Do not let a newly claimed seat
      // be silently discarded just because it joined between games.
      if (room.lifecycle.status === "intermission") room.lifecycle.readySeatIds = [...new Set([...room.lifecycle.readySeatIds, seatId])];
    }
    if (!wasClaimed) refreshNextGameStarter(room, { rosterChanged: true });
    room.version += 1;
    this.recordLedger(room, seat.claimed && input.reclaimToken ? "seat_reclaimed" : "seat_claimed", seatId, { name: seat.name, commanderCount: seat.commanderCount });
    this.tableDeviceActivity.record(connection.tableDeviceId);
    if (!wasClaimed) {
      this.productMeasurement.record({ event: "seat_claim_succeeded" });
      if (room.seats.filter((item) => item.claimed).length === 2) this.productMeasurement.record({ event: "second_player_joined" });
    }
    this.broadcast(room);
    return { snapshot: this.snapshot(room), seatId, ...(!input.reclaimToken ? { reclaimToken } : {}) };
  }

  requireOwner(room, connectionId) {
    const connection = this.getConnection(connectionId);
    if (!connection.seatKey?.startsWith(`${room.code}:`)) {
      throw Object.assign(new Error("This connection does not own a seat in the room"), { status: 403, code: "NOT_SEAT_OWNER" });
    }
    const seatId = Number(connection.seatKey.slice(room.code.length + 1));
    const seat = room.seats[seatId];
    if (!seat || seat.ownerConnectionId !== connectionId) {
      throw Object.assign(new Error("Seat ownership changed; reconnect and reclaim"), { status: 403, code: "NOT_SEAT_OWNER" });
    }
    return { connection, seat, seatId };
  }

  /**
   * A room snapshot is public, but a reconnecting client also needs to know
   * whether its current server-side connection still owns its seat.  This is
   * deliberately a boolean rather than a credential-bearing seat detail.
   */
  ownershipStatus(room, connectionId) {
    if (!connectionId) return null;
    try {
      const { seatId } = this.requireOwner(room, connectionId);
      return { ownsSeat: true, seatId };
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) return { ownsSeat: false };
      throw error;
    }
  }

  mutateOwnSeat(code, connectionId, input = {}, { clearNextGameReady = false } = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seat } = this.requireOwner(room, connectionId);
    if (input.baseVersion !== room.version) {
      throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), {
        status: 409,
        code: "VERSION_CONFLICT",
        snapshot: this.snapshot(room),
      });
    }
    const counters = input.counters ?? {};
    if (!counters || typeof counters !== "object" || Array.isArray(counters)) {
      throw Object.assign(new Error("counters must be an object"), { status: 400, code: "INVALID_INPUT" });
    }
    const nextCounters = { ...seat.counters };
    for (const [key, value] of Object.entries(counters)) {
      if (!MUTABLE_COUNTERS.has(key)) throw Object.assign(new Error(`Unknown counter: ${key}`), { status: 400, code: "INVALID_INPUT" });
      const min = key === "life" ? -999 : 0;
      nextCounters[key] = asInteger(value, key, min, 999);
    }
    const nextCommander = { ...seat.commanderDamageReceived };
    const commander = input.commanderDamageReceived ?? {};
    if (!commander || typeof commander !== "object" || Array.isArray(commander)) {
      throw Object.assign(new Error("commanderDamageReceived must be an object"), { status: 400, code: "INVALID_INPUT" });
    }
    const allowedCommanderSources = new Set(commanderSources(room).map((source) => source.id));
    for (const [source, value] of Object.entries(commander)) {
      if (!allowedCommanderSources.has(source)) {
        throw Object.assign(new Error("Commander damage may reference only another claimed seat's active commander source"), {
          status: 400,
          code: "INVALID_INPUT",
        });
      }
      nextCommander[source] = asInteger(value, `commanderDamageReceived.${source}`, 0, 999);
    }
    const hasCommanderCount = input.commanderCount !== undefined;
    const nextCommanderCount = normalizeCommanderCount(input.commanderCount, seat.commanderCount);
    const hasCommanderNames = input.commanderNames !== undefined;
    const nextCommanderNames = normalizeCommanderNames(input.commanderNames, nextCommanderCount, seat.commanderNames);
    const nextCommanderColors = normalizeCommanderColors(input.commanderColors, nextCommanderCount, seat.commanderColors);
    const hasName = input.name !== undefined;
    const nextName = normalizeName(input.name, seat.name);
    const commanderCastCounts = input.commanderCastCounts === undefined ? {} : input.commanderCastCounts;
    if (!commanderCastCounts || typeof commanderCastCounts !== "object" || Array.isArray(commanderCastCounts)) {
      throw Object.assign(new Error("commanderCastCounts must be an object"), { status: 400, code: "INVALID_INPUT" });
    }
    if (["complete", "intermission"].includes(room.lifecycle?.status) && (Object.keys(counters).length || Object.keys(commander).length || Object.keys(commanderCastCounts).length)) {
      throw Object.assign(new Error("Counters are locked while this game is complete or being set up"), { status: 409, code: "GAME_NOT_PLAYING", snapshot: this.snapshot(room) });
    }
    if (input.nextCommanderTax !== undefined) {
      throw Object.assign(new Error("nextCommanderTax is derived from commanderCastCounts and cannot be mutated"), {
        status: 400,
        code: "INVALID_INPUT",
      });
    }
    const currentlyActiveOwnSources = new Set(ownCommanderSourceIds(seat));
    const nextActiveOwnSources = new Set(ownCommanderSourceIds(seat, nextCommanderCount));
    const nextCommanderCastCounts = { ...seat.commanderCastCounts };
    for (const [sourceId, value] of Object.entries(commanderCastCounts)) {
      if (!currentlyActiveOwnSources.has(sourceId) || !nextActiveOwnSources.has(sourceId)) {
        throw Object.assign(new Error("Commander cast counts may reference only the owner's active commander sources"), {
          status: 400,
          code: "INVALID_INPUT",
        });
      }
      nextCommanderCastCounts[sourceId] = asInteger(value, `commanderCastCounts.${sourceId}`, 0, 999);
    }
    if (Object.keys(counters).length === 0 && Object.keys(commander).length === 0 && Object.keys(commanderCastCounts).length === 0 && !hasCommanderCount && !hasCommanderNames && !hasName) {
      throw Object.assign(new Error("Mutation contains no changes"), { status: 400, code: "INVALID_INPUT" });
    }
    const eliminationBefore = eliminationState(seat), wasEliminated = seatIsEliminated(seat);
    seat.name = nextName;
    seat.counters = nextCounters;
    seat.commanderDamageReceived = nextCommander;
    seat.commanderCastCounts = nextCommanderCastCounts;
    seat.commanderCount = nextCommanderCount;
    seat.commanderNames = nextCommanderNames;
    seat.commanderColors = nextCommanderColors;
    synchronizeCommanderState(room);
    this.rememberElimination(room, seat, eliminationBefore, wasEliminated);
    const now = this.now(); recordLastPlayerStanding(room, now); this.schedulePendingFinish(room);
    const automaticHandoff = advancePastEliminatedActiveSeat(room, now);
    if (clearNextGameReady) room.lifecycle.readySeatIds = room.lifecycle.readySeatIds.filter(id => id !== seat.seatId);
    room.version += 1;
    this.recordLedger(room, "seat_configured", seat.seatId, {
      counters: Object.keys(counters), commanderDamageSources: Object.keys(commander), commanderCastSources: Object.keys(commanderCastCounts),
      renamed: hasName, commanderCountChanged: hasCommanderCount, commanderNamesChanged: hasCommanderNames,
    });
    if (automaticHandoff) this.recordLedger(room, "turn_auto_advanced_after_elimination", seat.seatId, automaticHandoff);
    this.recordCompletion(room);
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  adjustOwnSeat(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seat } = this.requireOwner(room, connectionId);
    if (input.lifeEpoch !== undefined && input.lifeEpoch !== lifeEpoch(room)) {
      throw Object.assign(new Error("The table has moved to another game."), {
        status: 409, code: "LIFE_GAME_CHANGED", snapshot: this.snapshot(room),
      });
    }
    if (["complete", "intermission"].includes(room.lifecycle?.status)) throw Object.assign(new Error("Counters are locked while this game is complete or being set up"), { status: 409, code: "GAME_NOT_PLAYING", snapshot: this.snapshot(room) });
    const operationId = input.operationId;
    if (operationId !== undefined && (typeof operationId !== "string" || operationId.length < 16 || operationId.length > 128)) {
      throw Object.assign(new Error("operationId must be a client-generated opaque identifier"), { status: 400, code: "INVALID_INPUT" });
    }
    if (operationId && seat.recentOperationIds.has(operationId)) return { snapshot: seat.recentOperationIds.get(operationId) || this.snapshot(room), deduplicated: true };
    const counter = input.counter;
    const delta = asInteger(input.delta, "delta", -999, 999);
    if (!MUTABLE_COUNTERS.has(counter) || delta === 0) {
      throw Object.assign(new Error("Adjustments require one supported counter and a non-zero delta"), { status: 400, code: "INVALID_INPUT" });
    }
    const eliminationBefore = eliminationState(seat), wasEliminated = seatIsEliminated(seat);
    let applied = delta;
    if (counter === "commanderDamage") {
      // A legacy durable record can predate this map. Repair it before the
      // atomic damage update instead of turning a valid counter action into a
      // server error.
      if (!seat.commanderDamageReceived || typeof seat.commanderDamageReceived !== "object") synchronizeCommanderState(room);
      const sourceId = input.commanderSourceId;
      const allowed = new Set(commanderSources(room).map((source) => source.id));
      if (!allowed.has(sourceId)) {
        throw Object.assign(new Error("Commander damage may reference only a claimed seat's active commander source"), { status: 400, code: "INVALID_INPUT" });
      }
      const previousDamage = seat.commanderDamageReceived[sourceId] ?? 0;
      applied = Math.max(-previousDamage, delta);
      seat.commanderDamageReceived[sourceId] = previousDamage + applied;
      seat.counters.life = Math.max(-999, Math.min(999, seat.counters.life - applied));
    } else {
      const minimum = counter === "life" ? -999 : 0;
      const before = seat.counters[counter] ?? 0; seat.counters[counter] = Math.max(minimum, Math.min(999, before + delta)); applied = seat.counters[counter] - before;
    }
    if (counter === "poison" && applied > 0) seat.counterTotals = { ...(seat.counterTotals || {}), poison: (seat.counterTotals?.poison || 0) + applied };
    recordMatchMoment(seat, { counter, delta: applied, commanderSourceId: input.commanderSourceId, lifeBefore: counter === "commanderDamage" ? seat.counters.life + applied : counter === "life" ? seat.counters.life - applied : seat.counters.life, lifeAfter: seat.counters.life, gameStarted: room.turn.gameStarted, isOwnTurn: room.turn.activeSeatId === seat.seatId, turnKey: room.turn.momentTurnKey ?? room.turn.turnStartedAt, isCorrection: counter === 'life' && input.isCorrection === true });
    this.rememberElimination(room, seat, eliminationBefore, wasEliminated);
    const now = this.now(); recordLastPlayerStanding(room, now); this.schedulePendingFinish(room);
    const automaticHandoff = advancePastEliminatedActiveSeat(room, now);
    room.version += 1;
    if (operationId) {
      seat.recentOperationIds.set(operationId, null);
      while (seat.recentOperationIds.size > MAX_RECENT_OPERATION_IDS) seat.recentOperationIds.delete(seat.recentOperationIds.keys().next().value);
    }
    this.recordLedger(room, "counter_adjusted", seat.seatId, { counter, delta: applied, ...(counter === "commanderDamage" ? { commanderSourceId: input.commanderSourceId } : {}) });
    if (automaticHandoff) this.recordLedger(room, "turn_auto_advanced_after_elimination", seat.seatId, automaticHandoff);
    this.recordCompletion(room);
    this.broadcast(room);
    const snapshot = this.snapshot(room);
    if (operationId) seat.recentOperationIds.set(operationId, snapshot);
    return { snapshot };
  }

  resolveRadiation(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seat, seatId } = this.requireOwner(room, connectionId);
    if (!room.turn.gameStarted || seatId !== room.turn.activeSeatId) throw Object.assign(new Error("Only the active player may resolve radiation"), { status: 403, code: "NOT_ACTIVE_PLAYER" });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    if (["complete", "intermission"].includes(room.lifecycle?.status)) throw Object.assign(new Error("This game is not playing."), { status: 409, code: "GAME_NOT_PLAYING", snapshot: this.snapshot(room) });
    const eliminationBefore = eliminationState(seat), wasEliminated = seatIsEliminated(seat);
    const nonlandCount = asInteger(input.nonlandCount, "nonlandCount", 0, 999); const removed = Math.min(nonlandCount, seat.counters.radiation || 0);
    seat.counters.radiation -= removed; seat.counters.life = Math.max(-999, seat.counters.life - nonlandCount);
    const now = this.now(); recordMatchMoment(seat, { counter: "life", delta: -nonlandCount, lifeBefore: seat.counters.life + nonlandCount, lifeAfter: seat.counters.life, gameStarted: true, isOwnTurn: true, turnKey: room.turn.momentTurnKey ?? room.turn.turnStartedAt }); this.rememberElimination(room, seat, eliminationBefore, wasEliminated); recordLastPlayerStanding(room, now); this.schedulePendingFinish(room); const automaticHandoff = advancePastEliminatedActiveSeat(room, now); room.version += 1;
    this.recordLedger(room, "radiation_resolved", seatId, { nonlandCount, removed }); if (automaticHandoff) this.recordLedger(room, "turn_auto_advanced_after_elimination", seatId, automaticHandoff); this.recordCompletion(room); this.broadcast(room); return { snapshot: this.snapshot(room) };
  }

  resetRoom(code, connectionId, input = {}, { preparedGameId } = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host seat may reset the room"), { status: 403, code: "HOST_ONLY" });
    if (input.baseVersion !== room.version) {
      throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    }
    this.completePlaytest(room, this.now(), { incomplete: !room.gameResult });
    const previousStartingSeatId = Number.isInteger(room.turn.startingPlayerSeatId)
      ? room.turn.startingPlayerSeatId
      : room.turn.activeSeatId;
    const nextStartingSeatId = nextClaimedSeatId(room.seats, previousStartingSeatId);
    room.lastGameWinnerSeatId = Number.isInteger(room.gameResult?.winnerSeatId)
      ? room.gameResult.winnerSeatId
      : null;
    for (const seat of room.seats) resetSeatForNextGame(seat, room.config.startingLife);
    room.lastCoinToss = null;
    room.gameResult = null; room.gameAccolades = null; room.automaticEliminationOrder = []; room.quickFeedbackRecordedAt = null;
    room.lifecycle = { status: "lobby", seatIds: room.seats.filter((seat) => seat.claimed).map((seat) => seat.seatId), readySeatIds: [], seatOrderConfirmed: false };
    room.gameId = preparedGameId || opaque(12);
    room.ledgerSequence = 0;
    room.ledgerLastCheckpointAt = this.now();
    room.ledgerCompletedAt = null;
    const cueMode = ["sound", "vibrate", "both"].includes(room.turn.cueMode) ? room.turn.cueMode : "off";
    room.turn = {
      activeSeatId: nextStartingSeatId,
      gameStarted: false,
      gameStartedAt: null,
      turnStartedAt: null,
      turnNumber: 0,
      roundEndsAt: null,
      startingPlayerSeatId: nextStartingSeatId,
      startingPlayerRoll: null,
      lastHandoff: null,
      trackingEnabled: true,
      cueMode,
      pausedAt: null,
      pausedDurationMs: 0,
    };
    room.version += 1;
    this.recordLedger(room, "room_reset", seatId);
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  tossCoin(code, connectionId) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId } = this.requireOwner(room, connectionId);
    room.lastCoinToss = {
      result: (randomBytes(1)[0] & 1) === 0 ? "heads" : "tails",
      tossedBySeatId: seatId,
      tossedAt: this.now(),
    };
    this.recordLedger(room, "coin_tossed", seatId, { result: room.lastCoinToss.result });
    // A toss is shared table utility information, not gameplay state. It is
    // broadcast without advancing the counter-write version, avoiding a
    // needless conflict with a simultaneous life update.
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  declareWinner(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host seat may declare a winner"), { status: 403, code: "HOST_ONLY" });
    if (room.gameResult) throw Object.assign(new Error("This game already has a result"), { status: 409, code: "GAME_COMPLETE", snapshot: this.snapshot(room) });
    if (!room.turn.gameStarted) throw Object.assign(new Error("Start the game before declaring a winner"), { status: 409, code: "GAME_NOT_STARTED", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) {
      throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    }
    const winnerSeatId = asInteger(input.winnerSeatId, "winnerSeatId", 0, room.config.playerCount - 1);
    if (!gameSeats(room).some((seat) => seat.seatId === winnerSeatId)) throw Object.assign(new Error("A winner must be in this game"), { status: 400, code: "INVALID_INPUT" });
    const declarationDetail = typeof input.declarationDetail === "string" ? input.declarationDetail.normalize("NFC").trim().replace(/\s+/gu, " ") : "";
    if (Array.from(declarationDetail).length > 160 || /[\p{Cc}\p{Cf}]/u.test(declarationDetail)) throw Object.assign(new Error("Winner reason must contain at most 160 printable characters"), { status: 400, code: "INVALID_INPUT" });
    const winCondition = ["alternate_win", "concession", "other_declared"].includes(input.winCondition) ? input.winCondition : "other_declared";
    room.gameResult = { winnerSeatId, reason: "declared_winner", winCondition, declarationDetail: declarationDetail || null, decidedAt: this.now() };
    room.lifecycle.status = "complete";
    room.version += 1;
    this.recordLedger(room, "winner_declared", seatId, { winnerSeatId, winCondition, declarationDetail: declarationDetail || null });
    this.recordCompletion(room);
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  declareTie(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host seat may record a tie"), { status: 403, code: "HOST_ONLY" });
    if (!room.turn.gameStarted) throw Object.assign(new Error("Start the game before recording a tie"), { status: 409, code: "GAME_NOT_STARTED", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    if (room.protocolVersion !== CURRENT_TABLE_PROTOCOL_VERSION) throw Object.assign(new Error("Start a new pod with the updated app to record a tie."), { status: 409, code: "TIE_REQUIRES_NEW_POD", snapshot: this.snapshot(room) });
    if (room.gameResult || room.lifecycle?.status !== "playing") throw Object.assign(new Error("This game has already ended"), { status: 409, code: "GAME_ALREADY_COMPLETE", snapshot: this.snapshot(room) });
    const participants = gameSeats(room);
    const tiedSeatIds = participants.filter((seat) => !seatIsEliminated(seat)).map((seat) => seat.seatId);
    if (tiedSeatIds.length !== 2) throw Object.assign(new Error("A tie requires exactly two remaining players"), { status: 409, code: "TIE_REQUIRES_TWO_PLAYERS", snapshot: this.snapshot(room) });
    const winnerSeatIds = participants.length > 2 ? [...tiedSeatIds] : [];
    const eliminated = participants.filter(seatIsEliminated).map(seat => seat.seatId);
    const inferred = [...new Set(room.automaticEliminationOrder || [])].filter(id => eliminated.includes(id)).toReversed();
    for (const id of eliminated) if (!inferred.includes(id)) inferred.push(id);
    room.gameResult = { winnerSeatId: null, reason: "agreed_tie", tiedSeatIds, winnerSeatIds, decidedAt: this.now(),
      placementGroups: [tiedSeatIds, ...inferred.map(id => [id])] };
    room.lifecycle.status = "complete";
    room.version += 1;
    this.recordLedger(room, "tie_declared", seatId, { tiedSeatIds, winnerSeatIds });
    this.recordCompletion(room);
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  completeTimedDraw(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error('Only the Table host can confirm a timed draw.'), { status: 403, code: 'HOST_ONLY' });
    if (room.gameResult?.reason === 'timed_draw') return { snapshot: this.snapshot(room) };
    if (!room.turn.gameStarted || room.gameResult) throw Object.assign(new Error('This Table is not playing.'), { status: 409, code: 'GAME_NOT_PLAYING' });
    if (input.baseVersion !== room.version) throw Object.assign(new Error('State changed; review the latest Table.'), { status: 409, code: 'VERSION_CONFLICT', snapshot: this.snapshot(room) });
    const starters = gameSeats(room); const survivors = starters.filter(seat => !seatIsEliminated(seat));
    if (survivors.length < 2) throw Object.assign(new Error('A timed draw needs at least two surviving players.'), { status: 409, code: 'DRAW_NOT_AVAILABLE' });
    const eliminated = starters.filter(seatIsEliminated).map(seat => seat.seatId);
    const inferred = [...new Set(room.automaticEliminationOrder || [])].filter(id => eliminated.includes(id)).toReversed();
    for (const id of eliminated) if (!inferred.includes(id)) inferred.push(id);
    room.gameResult = { winnerSeatId: null, reason: 'timed_draw', decidedAt: this.now(),
      placementGroups: [survivors.map(seat => seat.seatId), ...inferred.map(id => [id])] };
    room.lifecycle.status = 'complete'; room.version++;
    this.recordLedger(room, 'timed_draw_confirmed', seatId, { survivorSeatIds: survivors.map(seat => seat.seatId) });
    this.recordCompletion(room); this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  beginIntermission(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host can set up the next game"), { status: 403, code: "HOST_ONLY" });
    if (!room.gameResult || room.lifecycle?.status !== "complete") throw Object.assign(new Error("Finish this game before setting up the next one"), { status: 409, code: "GAME_NOT_COMPLETE", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    const previousStarter = Number.isInteger(room.turn.startingPlayerSeatId) ? room.turn.startingPlayerSeatId : room.turn.activeSeatId;
    const nextSeatIds = gameSeats(room).map((seat) => seat.seatId);
    for (const seat of room.seats) resetSeatForNextGame(seat, room.config.startingLife);
    room.lastGameWinnerSeatId = room.gameResult.winnerSeatId;
    const { selectedSeatId: nextStarter, ...nextGameStarter } = nextGameStarterPolicy({ previousStarterSeatId: previousStarter, previousSeatIds: nextSeatIds, seatIds: nextSeatIds });
    room.lifecycle = { status: "intermission", seatIds: nextSeatIds, readySeatIds: [], nextGameStarter };
    room.turn = { ...room.turn, activeSeatId: nextStarter, gameStarted: false, gameStartedAt: null, turnStartedAt: null, turnNumber: 0, roundEndsAt: null, startingPlayerSeatId: nextStarter, startingPlayerRoll: null, lastHandoff: null, pausedAt: null, pausedDurationMs: 0 };
    room.version += 1; this.recordLedger(room, "next_game_setup_started", seatId, { seatIds: nextSeatIds }); this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  setNextGameReady(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (room.lifecycle?.status !== "intermission" || !room.lifecycle.seatIds.includes(seatId)) throw Object.assign(new Error("This seat is not in next-game setup"), { status: 409, code: "NOT_IN_INTERMISSION", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    const ready = input.ready !== false;
    room.lifecycle.readySeatIds = ready ? [...new Set([...room.lifecycle.readySeatIds, seatId])] : room.lifecycle.readySeatIds.filter((id) => id !== seatId);
    room.version += 1; this.recordLedger(room, ready ? "next_game_ready" : "next_game_not_ready", seatId); this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  setNextGameSetup(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId } = this.requireOwner(room, connectionId);
    if (room.lifecycle?.status !== 'intermission' || !room.lifecycle.seatIds.includes(seatId)) throw Object.assign(new Error('This seat is not in next-game setup.'), { status: 409, code: 'NOT_IN_INTERMISSION', snapshot: this.snapshot(room) });
    const fields = ['baseVersion', 'commanderCount', 'commanderNames', 'commanderColors'];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !fields.includes(key))) throw Object.assign(new Error('Next-game setup can change only your commander details.'), { status: 400, code: 'INVALID_INPUT' });
    return this.mutateOwnSeat(code, connectionId, {
      baseVersion: input.baseVersion, commanderCount: input.commanderCount,
      commanderNames: input.commanderNames, commanderColors: input.commanderColors,
    }, { clearNextGameReady: true });
  }

  skipNextGameSeat(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host can change the next-game roster"), { status: 403, code: "HOST_ONLY" });
    if (room.lifecycle?.status !== "intermission") throw Object.assign(new Error("Open next-game setup first"), { status: 409, code: "NOT_IN_INTERMISSION", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    const targetSeatId = asInteger(input.seatId, "seatId", 0, room.config.playerCount - 1);
    if (targetSeatId === room.hostSeatId || !room.lifecycle.seatIds.includes(targetSeatId)) throw Object.assign(new Error("Choose another next-game seat to skip"), { status: 400, code: "INVALID_INPUT" });
    room.lifecycle.seatIds = room.lifecycle.seatIds.filter((id) => id !== targetSeatId);
    room.lifecycle.readySeatIds = room.lifecycle.readySeatIds.filter((id) => id !== targetSeatId);
    refreshNextGameStarter(room, { rosterChanged: true });
    room.version += 1; this.recordLedger(room, "next_game_seat_skipped", seatId, { targetSeatId }); this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  openTableSeats(code, connectionId, input = {}) {
    const room = this.room(code), { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error('Only the host can open more table seats.'), { status: 403, code: 'HOST_ONLY' });
    this.requireNoPendingFinish(room);
    if (!['lobby', 'intermission'].includes(room.lifecycle?.status)) throw Object.assign(new Error('Add players before starting or during next-game setup.'), { status: 409, code: 'GAME_IN_PROGRESS', snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) throw Object.assign(new Error('The table changed. Review the latest state and try again.'), { status: 409, code: 'VERSION_CONFLICT', snapshot: this.snapshot(room) });
    const maximumSeats = 8, previousCapacity = room.seats.length;
    if (previousCapacity === maximumSeats) return { snapshot: this.snapshot(room) };
    // Append only: existing IDs, ownership proofs, completed games and turn order stay intact.
    for (let id = previousCapacity; id < maximumSeats; id++) room.seats.push({
      seatId: id, name: `P${id + 1}`, claimed: false, ownerConnectionId: null, tokenHash: null,
      recentOperationIds: new Map(), commanderCount: 1, commanderNames: [''], commanderColors: [[]],
      counters: { life: room.config.startingLife, radiation: 0, poison: 0, energy: 0, generic: 0 },
      counterTotals: { poison: 0 }, alternateElimination: null,
      commanderDamageReceived: {}, commanderCastCounts: {}, matchMoment: blankMatchMoment(room.config.startingLife),
    });
    room.config = { ...room.config, playerCount: maximumSeats, seatCapacity: maximumSeats };
    synchronizeCommanderState(room);
    room.version++;
    this.recordLedger(room, 'table_seats_opened', seatId, { previousCapacity, seatCapacity: maximumSeats });
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  reorderNextGameSeats(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host can arrange physical table seats"), { status: 403, code: "HOST_ONLY" });
    const activeGame = room.lifecycle?.status === "playing" && room.turn.gameStarted && !room.gameResult;
    if (!["lobby", "intermission"].includes(room.lifecycle?.status) && !activeGame) throw Object.assign(new Error("Arrange seats during setup or an active game"), { status: 409, code: "GAME_IN_PROGRESS", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    const proposed = input.seatIds;
    const expected = room.lifecycle.seatIds;
    if (!Array.isArray(proposed) || proposed.length !== expected.length || new Set(proposed).size !== proposed.length || proposed.some((id) => !Number.isInteger(id)) || proposed.some((id) => !expected.includes(id))) {
      throw Object.assign(new Error("Send every current table seat once when arranging the table"), { status: 400, code: "INVALID_INPUT" });
    }
    room.lifecycle.seatIds = [...proposed]; room.lifecycle.seatOrderConfirmed = true;
    refreshNextGameStarter(room, { rosterChanged: true });
    room.version += 1; this.recordLedger(room, "table_seats_reordered", seatId, { seatIds: room.lifecycle.seatIds }); this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  eliminatePlayer(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host seat may mark a player eliminated"), { status: 403, code: "HOST_ONLY" });
    if (room.gameResult) throw Object.assign(new Error("This game already has a result"), { status: 409, code: "GAME_COMPLETE", snapshot: this.snapshot(room) });
    if (!room.turn.gameStarted) throw Object.assign(new Error("Start the game before marking an elimination"), { status: 409, code: "GAME_NOT_STARTED", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    const targetSeatId = asInteger(input.targetSeatId, "targetSeatId", 0, room.config.playerCount - 1);
    const target = room.seats[targetSeatId];
    if (!target.claimed || seatIsEliminated(target)) throw Object.assign(new Error("Choose a living claimed player"), { status: 400, code: "INVALID_INPUT" });
    const reason = input.reason === "milled_out" ? "milled_out" : input.reason === "alternate_loss" ? "alternate_loss" : null;
    if (!reason) throw Object.assign(new Error("Choose an alternate loss reason"), { status: 400, code: "INVALID_INPUT" });
    const detail = typeof input.detail === "string" ? input.detail.normalize("NFC").trim().replace(/\s+/gu, " ") : "";
    if (Array.from(detail).length > 160 || /[\p{Cc}\p{Cf}]/u.test(detail)) throw Object.assign(new Error("Elimination detail must contain at most 160 printable characters"), { status: 400, code: "INVALID_INPUT" });
    const eliminationBefore = eliminationState(target), wasEliminated = seatIsEliminated(target);
    target.alternateElimination = { reason, detail: detail || null, decidedAt: this.now() };
    room.automaticEliminationOrder ||= [];
    if (!room.automaticEliminationOrder.includes(targetSeatId)) room.automaticEliminationOrder.push(targetSeatId);
    this.rememberElimination(room, target, eliminationBefore, wasEliminated);
    const now = this.now(); recordLastPlayerStanding(room, now, reason); this.schedulePendingFinish(room);
    const automaticHandoff = advancePastEliminatedActiveSeat(room, now);
    room.version += 1;
    this.recordLedger(room, "player_eliminated", seatId, { targetSeatId, reason, detail: detail || null });
    if (automaticHandoff) this.recordLedger(room, "turn_auto_advanced_after_elimination", seatId, automaticHandoff);
    this.recordCompletion(room);
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  leaveIntermission(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { connection, seat, seatId } = this.requireOwner(room, connectionId);
    if (room.lifecycle?.status !== "intermission") throw Object.assign(new Error("You can leave after a game, while the next game is being set up"), { status: 409, code: "NOT_IN_INTERMISSION", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    refreshNextGameStarter(room);
    room.lifecycle.nextGameStarter.departedSeatIds = [...new Set([...room.lifecycle.nextGameStarter.departedSeatIds, seatId])];
    room.lifecycle.seatIds = room.lifecycle.seatIds.filter((id) => id !== seatId);
    room.lifecycle.readySeatIds = room.lifecycle.readySeatIds.filter((id) => id !== seatId);
    seat.claimed = false;
    seat.ownerConnectionId = null;
    seat.tokenHash = null;
    seat.recentOperationIds = new Map();
    resetSeatForNextGame(seat, room.config.startingLife);
    connection.seatKey = null;
    this.closeStreams(connection, "left_table");
    if (seatId === room.hostSeatId) {
      room.hostSeatId = room.lifecycle.seatIds.find((id) => room.seats[id]?.claimed) ?? null;
      if (room.config.earnedTableSkinName) {
        room.config.tableSkinId = null;
        delete room.config.earnedTableSkinName;
      }
    }
    synchronizeCommanderState(room);
    refreshNextGameStarter(room, { rosterChanged: true });
    room.version += 1;
    this.recordLedger(room, "next_game_seat_left", seatId, { hostTransferredToSeatId: Number.isInteger(room.hostSeatId) ? room.hostSeatId : null });
    this.broadcast(room);
    return { snapshot: this.snapshot(room), left: true };
  }

  chooseStartingPlayer(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host seat may choose the starting player"), { status: 403, code: "HOST_ONLY" });
    if (room.turn.gameStarted) throw Object.assign(new Error("The game has already started"), { status: 409, code: "GAME_ALREADY_STARTED", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    const claimedSeats = gameSeats(room);
    if (claimedSeats.length < 2) throw Object.assign(new Error("At least two claimed players are needed to choose who goes first"), { status: 409, code: "NOT_ENOUGH_PLAYERS", snapshot: this.snapshot(room) });
    const useDefault = input.useDefault === true;
    if (useDefault && room.lifecycle?.status !== 'intermission') throw Object.assign(new Error('The automatic next-game starter is available during next-game setup'), { status: 400, code: 'INVALID_INPUT' });
    const requestedSeatId = useDefault ? room.lifecycle.nextGameStarter?.defaultSeatId : input.startingSeatId;
    const roll = requestedSeatId === undefined ? createStartingPlayerRoll(claimedSeats, this.now()) : null;
    const chosen = roll ? null : room.seats[asInteger(requestedSeatId, "startingSeatId", 0, room.config.playerCount - 1)];
    if (!roll && !claimedSeats.some(seat => seat.seatId === chosen?.seatId)) throw Object.assign(new Error("The starting player must be in this game's roster"), { status: 400, code: "INVALID_INPUT" });
    room.turn = roll
      ? { ...room.turn, startingPlayerRoll: roll, lastHandoff: null }
      : { ...room.turn, activeSeatId: chosen.seatId, startingPlayerSeatId: chosen.seatId, startingPlayerRoll: null, lastHandoff: null };
    if (!roll && room.lifecycle?.status === 'intermission') {
      room.lifecycle.nextGameStarter.overrideSeatId = useDefault ? null : chosen.seatId;
      refreshNextGameStarter(room);
    }
    room.version += 1;
    this.recordLedger(room, roll ? "first_player_roll_started" : "first_player_selected", seatId, roll ? { method: "local_d20" } : { startingSeatId: chosen.seatId, method: useDefault ? 'next_game_default' : "host" });
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  startGame(code, connectionId, input = {}, { preparedGameId } = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host seat may start the game"), { status: 403, code: "HOST_ONLY" });
    if (room.turn.gameStarted) throw Object.assign(new Error("The game has already started"), { status: 409, code: "GAME_ALREADY_STARTED", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    let claimedSeats = gameSeats(room);
    let playerCountAtStart = claimedSeats.length;
    if (room.lifecycle?.status === "intermission") {
      const readySet = new Set(room.lifecycle.readySeatIds);
      const unreadySeats = room.lifecycle.seatIds.filter((id) => !readySet.has(id));
      if (unreadySeats.length) throw Object.assign(new Error("Wait for every listed player to be ready, or remove them from the next game roster"), { status: 409, code: "PLAYERS_NOT_READY", snapshot: this.snapshot(room) });
      claimedSeats = gameSeats(room); playerCountAtStart = claimedSeats.length;
    } else {
      // Seats can be claimed in any order while a new pod is being set up.
      // That join order must never become turn order (for example P1, P2,
      // P4, P3). A first game always proceeds by the visible seat labels.
      if (!room.lifecycle.seatOrderConfirmed) room.lifecycle.seatIds = claimedSeats.map((seat) => seat.seatId).sort((a, b) => a - b);
      claimedSeats = gameSeats(room); playerCountAtStart = claimedSeats.length;
    }
    if (playerCountAtStart < 2) throw Object.assign(new Error("At least two claimed players are needed to start the game"), { status: 409, code: "NOT_ENOUGH_PLAYERS", snapshot: this.snapshot(room) });
    if (room.turn.startingPlayerRoll?.status === "rolling") throw Object.assign(new Error("Wait for every local d20 roll to report before starting the game"), { status: 409, code: "ROLL_IN_PROGRESS", snapshot: this.snapshot(room) });
    const startingSeatId = room.turn.startingPlayerSeatId ?? room.turn.activeSeatId;
    if (!claimedSeats.some(seat => seat.seatId === startingSeatId)) throw Object.assign(new Error("The starting player must be in this game's roster"), { status: 409, code: "INVALID_STARTING_PLAYER", snapshot: this.snapshot(room) });
    const startedAt = this.now();
    const usedLocalD20 = room.turn.startingPlayerRoll?.status === "complete";
    for (const seat of claimedSeats) {
      seat.matchMoment.playerCountAtStart = playerCountAtStart;
      seat.matchMoment.tableGameNumber = (seat.completedGamesAtTable ?? 0) + 1;
      seat.matchMoment.usedLocalD20 = usedLocalD20;
    }
    room.turn = {
      ...room.turn,
      activeSeatId: startingSeatId,
      gameStarted: true,
      gameStartedAt: startedAt,
      originalGameStartedAt: startedAt,
      turnStartedAt: startedAt,
      momentTurnKey: "start",
      turnNumber: 1,
      roundTrackingComplete: room.turn.trackingEnabled !== false,
      startedAsDevelopment: room.sessionKind === "development",
      startingCommanderSourceIds: commanderSources(room).filter(source => claimedSeats.some(seat => seat.seatId === source.ownerSeatId)).map(source => source.id),
      startingCommanderEvidence: Object.fromEntries(claimedSeats.map(seat => [seat.seatId, this.startingCommanderEvidenceFor(seat.commanderNames)])),
      roundEndsAt: room.config.roundLimitMinutes ? startedAt + room.config.roundLimitMinutes * 60 * 1000 : null,
      startingPlayerSeatId: startingSeatId,
      lastHandoff: null,
    };
    room.lifecycle = { status: "playing", seatIds: [...room.lifecycle.seatIds], readySeatIds: [] };
    room.gameResult = null; room.gameAccolades = null; room.automaticEliminationOrder = []; room.quickFeedbackRecordedAt = null;
    room.gameId = preparedGameId || opaque(12); room.ledgerSequence = 0; room.ledgerLastCheckpointAt = startedAt; room.ledgerCompletedAt = null;
    room.version += 1;
    this.recordLedger(room, "game_started", seatId, { startingSeatId: room.turn.startingPlayerSeatId });
    this.productMeasurement.record({ event: "game_started" });
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  handoffTurn(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId } = this.requireOwner(room, connectionId);
    if (room.gameResult) throw Object.assign(new Error("This game already has a result"), { status: 409, code: "GAME_COMPLETE", snapshot: this.snapshot(room) });
    if (!room.turn.gameStarted) throw Object.assign(new Error("Start the game before handing off turns"), { status: 409, code: "GAME_NOT_STARTED", snapshot: this.snapshot(room) });
    if (!room.turn.trackingEnabled) throw Object.assign(new Error("Turn tracking is off for this game"), { status: 409, code: "TURN_TRACKING_OFF", snapshot: this.snapshot(room) });
    if (room.turn.pausedAt) throw Object.assign(new Error("The host has paused turn tracking"), { status: 409, code: "TURN_PAUSED", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) {
      throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    }
    if (seatId !== room.turn.activeSeatId) {
      throw Object.assign(new Error("Only the active player may end this turn"), { status: 403, code: "NOT_ACTIVE_PLAYER" });
    }
    const handedOffAt = this.now();
    const previousTurnStartedAt = room.turn.turnStartedAt;
    // Connection status is deliberately not part of turn order: a disconnected
    // player keeps their turn until they reconnect. Only eliminated seats are skipped.
    const tableSeats = gameSeats(room);
    const livingClaimedSeats = tableSeats.filter((seat) => !seatIsEliminated(seat));
    const eligibleSeats = livingClaimedSeats.length ? livingClaimedSeats : tableSeats;
    // Keep the eliminated player's physical position as the handoff starting
    // point. Looking them up after filtering would produce -1 and incorrectly
    // restart the turn at the first eligible seat.
    const currentIndex = tableSeats.findIndex((seat) => seat.seatId === seatId);
    const toSeat = Array.from({ length: tableSeats.length }, (_, offset) => tableSeats[(currentIndex + offset + 1) % tableSeats.length])
      .find((seat) => eligibleSeats.includes(seat));
    const toSeatId = (toSeat || eligibleSeats[0]).seatId;
    const roundAdvance = crossesStartingSeat(room, seatId, toSeatId);
    const turnLengthMs = Math.max(0, handedOffAt - (previousTurnStartedAt ?? handedOffAt));
    const countedAfterReclaim = room.seats[seatId].matchMoment?.reclaimedDuringGame === true;
    room.turn = {
      ...room.turn,
      activeSeatId: toSeatId,
      turnStartedAt: handedOffAt,
      momentTurnKey: room.ledgerSequence + 1,
      turnNumber: (room.turn.turnNumber || 1) + roundAdvance,
      lastHandoff: {
        fromSeatId: seatId, toSeatId, handedOffAt, turnLengthMs, roundAdvance, countedAfterReclaim,
        previousMomentTurnKey: room.turn.momentTurnKey ?? previousTurnStartedAt,
      },
    };
    recordTurnMoment(room.seats[seatId], turnLengthMs);
    room.version += 1;
    this.recordLedger(room, "turn_handed_off", seatId, { toSeatId, turnLengthMs });
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  undoTurnHandoff(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId, seat } = this.requireOwner(room, connectionId);
    if (room.gameResult) throw Object.assign(new Error("This game already has a result"), { status: 409, code: "GAME_COMPLETE", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) {
      throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    }
    const handoff = room.turn.lastHandoff;
    if (!handoff || this.now() - handoff.handedOffAt > 15_000) {
      throw Object.assign(new Error("The turn-handoff undo window has expired"), { status: 409, code: "HANDOFF_UNDO_EXPIRED", snapshot: this.snapshot(room) });
    }
    if (handoff.automatic) throw Object.assign(new Error("An elimination handoff cannot be undone"), { status: 409, code: "ELIMINATION_HANDOFF_FINAL" });
    if (seatId !== handoff.fromSeatId) {
      throw Object.assign(new Error("Only the player who ended the turn may undo that handoff"), { status: 403, code: "HANDOFF_UNDO_OWNER_ONLY" });
    }
    if (seat.matchMoment) {
      seat.matchMoment.turnCount = Math.max(0, (seat.matchMoment.turnCount || 0) - 1);
      seat.matchMoment.totalTurnMs = Math.max(0, (seat.matchMoment.totalTurnMs || 0) - handoff.turnLengthMs);
      if (handoff.countedAfterReclaim) seat.matchMoment.turnsAfterReclaim = Math.max(0, (seat.matchMoment.turnsAfterReclaim || 0) - 1);
    }
    const roundAdvance = handoff.roundAdvance ?? Number(handoff.toSeatId === room.turn.startingPlayerSeatId);
    room.turn = {
      ...room.turn,
      activeSeatId: handoff.fromSeatId,
      turnStartedAt: this.now() - handoff.turnLengthMs,
      momentTurnKey: handoff.previousMomentTurnKey ?? handoff.handedOffAt,
      turnNumber: Math.max(1, (room.turn.turnNumber || 1) - roundAdvance),
      lastHandoff: null,
    };
    room.version += 1;
    this.recordLedger(room, "turn_handoff_undone", seatId, { toSeatId: handoff.fromSeatId });
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  resolveStreamTarget(code, connectionId, { maxStreamsPerConnection = 2, maxStreamsGlobal = 64 } = {}) {
    const room = this.room(code);
    const { connection } = this.requireOwner(room, connectionId);
    const streamCount = [...this.connections.values()].reduce((total, item) => total + item.streams.size, 0);
    if (connection.streams.size >= maxStreamsPerConnection || streamCount >= maxStreamsGlobal) {
      throw Object.assign(new Error("Too many live update connections. Close an older tab and try again."), { status: 429, code: "SSE_LIMIT" });
    }
    return { room, connection };
  }

  recordFieldTest(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host may record a field test"), { status: 403, code: "HOST_ONLY" });
    if (!room.turn.gameStarted) throw Object.assign(new Error("Start the game before recording a field test"), { status: 409, code: "GAME_NOT_STARTED" });
    if (room.fieldTestRecordedAt) throw Object.assign(new Error("This game already has a field-test record"), { status: 409, code: "FIELD_TEST_ALREADY_RECORDED" });
    const deviceMix = ["mixed", "ios", "android", "unknown"].includes(input.deviceMix) ? input.deviceMix : null;
    const repeatUse = ["yes", "no", "unknown"].includes(input.repeatUse) ? input.repeatUse : null;
    const dispute = ["none", "app", "other", "unknown"].includes(input.dispute) ? input.dispute : null;
    const allowedIssues = new Set(["setup", "reclaim", "reconnect", "authority", "readability", "turn-flow", "other"]);
    const issues = Array.isArray(input.issues) ? [...new Set(input.issues)] : [];
    if (!input.realTable || !deviceMix || !repeatUse || !dispute || issues.length > 3 || issues.some((issue) => !allowedIssues.has(issue))) throw Object.assign(new Error("Complete the bounded field-test record"), { status: 400, code: "INVALID_FIELD_TEST" });
    const note = typeof input.note === "string" ? input.note.normalize("NFC").trim().replace(/\s+/gu, " ") : "";
    if (Array.from(note).length > 500 || /[\p{Cc}\p{Cf}]/u.test(note)) throw Object.assign(new Error("Field-test notes must contain at most 500 printable characters"), { status: 400, code: "INVALID_FIELD_TEST" });
    const now = this.now();
    if (room.sessionKind === "development") throw Object.assign(new Error("Development runs cannot be recorded as field tests"), { status: 409, code: "DEVELOPMENT_RUN" });
    const record = { schemaVersion: 1, gameId: room.gameId, roomCode: room.code, recordedAt: now, realTable: true, playerCount: room.seats.filter((seat) => seat.claimed).length, setupMs: Math.max(0, room.turn.gameStartedAt - room.createdAt), elapsedMs: Math.max(0, now - room.turn.gameStartedAt), deviceMix, repeatUse, dispute, issues, note };
    room.fieldTestRecordedAt = now; this.ledger.fieldTest(record);
    return { record };
  }

  recordClientDiagnostic(code, connectionId, input = {}) {
    const room = this.room(code); const { seatId } = this.requireOwner(room, connectionId);
    this.recordLedger(room, "client_diagnostic", seatId, normalizeClientDiagnostic(input));
    return { recorded: true };
  }

  recordQuickFeedback(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (!room.gameResult || feedbackPromptSeatId(room) !== seatId || room.quickFeedbackRecordedAt) throw Object.assign(new Error("This check-in is not available."), { status: 409, code: "CHECKIN_UNAVAILABLE" });
    const response = ["yes", "not_quite"].includes(input.response) ? input.response : null;
    const issues = Array.isArray(input.issues) ? [...new Set(input.issues)].filter(issue => ["setup", "reclaim", "reconnect", "authority", "readability", "turn-flow", "other"].includes(issue)) : [];
    if (!response || issues.length > 3) throw Object.assign(new Error("Choose a valid response."), { status: 400, code: "INVALID_INPUT" });
    room.quickFeedbackRecordedAt = this.now(); this.recordLedger(room, "quick_feedback", seatId, { response, issues }); return { recorded: true };
  }

  setSessionKind(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host may classify this run"), { status: 403, code: "HOST_ONLY" });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    if (!["standard", "development"].includes(input.sessionKind)) throw Object.assign(new Error("Choose a valid run type"), { status: 400, code: "INVALID_INPUT" });
    room.sessionKind = input.sessionKind; room.version += 1; this.recordLedger(room, "session_kind_changed", seatId, { sessionKind: room.sessionKind }); this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  setTableSkin(code, connectionId, input = {}, { earnedTableSkinName } = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host may change the table appearance"), { status: 403, code: "HOST_ONLY" });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    const tableSkinId = input.tableSkinId == null || input.tableSkinId === '' ? null : String(input.tableSkinId);
    if (tableSkinId && !/^[A-Za-z0-9_-]{1,80}$/.test(tableSkinId)) throw Object.assign(new Error("Choose a valid published skin"), { status: 400, code: "INVALID_INPUT" });
    room.config = { ...room.config, tableSkinId };
    if (earnedTableSkinName) room.config.earnedTableSkinName = earnedTableSkinName;
    else delete room.config.earnedTableSkinName;
    room.version += 1;
    this.recordLedger(room, "table_skin_changed", seatId, { tableSkinId }); this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  setTurnTracking(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host seat may change turn tracking"), { status: 403, code: "HOST_ONLY" });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    if (typeof input.enabled !== "boolean") throw Object.assign(new Error("Turn tracking must be on or off"), { status: 400, code: "INVALID_INPUT" });
    const now = this.now();
    const pausedFor = room.turn.pausedAt == null ? 0 : Math.max(0, now - room.turn.pausedAt);
    room.turn = {
      ...room.turn,
      trackingEnabled: input.enabled,
      roundTrackingComplete: room.turn.roundTrackingComplete !== false && input.enabled,
      pausedAt: null,
      pausedDurationMs: (room.turn.pausedDurationMs ?? 0) + pausedFor,
      gameStartedAt: room.turn.gameStartedAt == null ? null : room.turn.gameStartedAt + pausedFor,
      turnStartedAt: input.enabled && room.turn.gameStarted ? now : room.turn.turnStartedAt,
      roundEndsAt: room.turn.roundEndsAt == null ? null : room.turn.roundEndsAt + pausedFor,
      lastHandoff: null,
    };
    room.version += 1;
    this.recordLedger(room, "turn_tracking_changed", seatId, { enabled: input.enabled });
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  setTurnCues(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host seat may change table turn cues"), { status: 403, code: "HOST_ONLY" });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    if (!["off", "sound", "vibrate", "both"].includes(input.cueMode)) throw Object.assign(new Error("Turn cue must be off, sound, vibrate, or both"), { status: 400, code: "INVALID_INPUT" });
    room.turn = { ...room.turn, cueMode: input.cueMode }; room.version += 1;
    this.recordLedger(room, "turn_cues_changed", seatId, { cueMode: input.cueMode }); this.broadcast(room); return { snapshot: this.snapshot(room) };
  }

  reportStartingPlayerRoll(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room); const { seatId } = this.requireOwner(room, connectionId);
    if (room.turn.gameStarted) throw Object.assign(new Error("The game has already started"), { status: 409, code: "GAME_ALREADY_STARTED", snapshot: this.snapshot(room) });
    const roll = room.turn.startingPlayerRoll; if (!roll || roll.status !== "rolling") throw Object.assign(new Error("There is no active d20 roll-off"), { status: 409, code: "NO_ACTIVE_ROLL", snapshot: this.snapshot(room) });
    const round = roll.rounds.at(-1); if (!round.contenderSeatIds.includes(seatId)) throw Object.assign(new Error("Only a current contender may report this roll"), { status: 403, code: "NOT_A_CONTENDER" });
    if (round.rolls.some((item) => item.seatId === seatId)) throw Object.assign(new Error("This seat has already reported its roll"), { status: 409, code: "ROLL_ALREADY_REPORTED", snapshot: this.snapshot(room) });
    const value = asInteger(input.value, "value", 1, 20); round.rolls.push({ seatId, value, reportedAt: this.now() });
    if (round.rolls.length === round.contenderSeatIds.length) {
      const high = Math.max(...round.rolls.map((item) => item.value)); const tiedSeatIds = round.rolls.filter((item) => item.value === high).map((item) => item.seatId); round.tiedSeatIds = tiedSeatIds;
      if (tiedSeatIds.length === 1) { roll.status = "complete"; roll.winnerSeatId = tiedSeatIds[0]; room.turn = { ...room.turn, activeSeatId: tiedSeatIds[0], startingPlayerSeatId: tiedSeatIds[0], startingPlayerRoll: roll, lastHandoff: null }; if (room.lifecycle?.status === 'intermission') { room.lifecycle.nextGameStarter.overrideSeatId = tiedSeatIds[0]; refreshNextGameStarter(room); } this.recordLedger(room, "first_player_selected", seatId, { startingSeatId: tiedSeatIds[0], method: "local_d20" }); }
      else roll.rounds.push({ contenderSeatIds: tiedSeatIds, rolls: [] });
    }
    room.version += 1; this.broadcast(room); return { snapshot: this.snapshot(room) };
  }

  setTurnPaused(code, connectionId, input = {}) {
    const room = this.room(code); this.requireNoPendingFinish(room);
    const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host seat may pause turn tracking"), { status: 403, code: "HOST_ONLY" });
    if (!room.turn.gameStarted || !room.turn.trackingEnabled) throw Object.assign(new Error("Turn tracking is not running"), { status: 409, code: "TURN_TRACKING_OFF", snapshot: this.snapshot(room) });
    if (input.baseVersion !== room.version) throw Object.assign(new Error("State changed; apply the latest snapshot before retrying"), { status: 409, code: "VERSION_CONFLICT", snapshot: this.snapshot(room) });
    const now = this.now();
    if (input.paused === true && room.turn.pausedAt == null) room.turn = { ...room.turn, pausedAt: now };
    else if (input.paused === false && room.turn.pausedAt != null) {
      const pausedFor = Math.max(0, now - room.turn.pausedAt);
      room.turn = { ...room.turn, pausedAt: null, pausedDurationMs: (room.turn.pausedDurationMs ?? 0) + pausedFor, turnStartedAt: room.turn.turnStartedAt + pausedFor, gameStartedAt: room.turn.gameStartedAt + pausedFor, roundEndsAt: room.turn.roundEndsAt ? room.turn.roundEndsAt + pausedFor : null };
    } else return { snapshot: this.snapshot(room) };
    room.version += 1;
    this.recordLedger(room, input.paused ? "turn_tracking_paused" : "turn_tracking_resumed", seatId, {});
    this.broadcast(room);
    return { snapshot: this.snapshot(room) };
  }

  async developerRecoverySave(roomCode) {
    let save = null;
    let status = "not_configured";
    if (typeof this.ledger.readRecoverySave === "function") {
      try {
        save = await this.ledger.readRecoverySave(roomCode);
        status = save ? "saved" : "missing";
      } catch {
        status = "unavailable";
      }
    }
    return {
      roomCode,
      status,
      savedAt: save?.savedAt ?? null,
      savedVersion: save?.savedVersion ?? null,
      liveVersion: this.rooms.get(roomCode)?.version ?? null,
    };
  }

  recoveryRecord(room, updatedAt = this.now()) {
    return {
      schemaVersion: 1, roomCode: room.code, updatedAt,
      hostRecoveryKeyHash: encodedHash(room.hostRecoveryKeyHash),
      room: {
        ...room,
        hostRecoveryKeyHash: undefined,
        seats: room.seats.map((seat) => ({
          ...seat,
          ownerConnectionId: null,
          tokenHash: seat.tokenHash ? encodedHash(seat.tokenHash) : null,
          recentOperationIds: [...(seat.recentOperationIds?.keys() || [])],
        })),
      },
    };
  }

  hydrateRecoveryRecord(code, record) {
    const room = record?.room;
    if (record?.schemaVersion !== 1 || typeof record.hostRecoveryKeyHash !== "string" || !record.hostRecoveryKeyHash
      || room?.code !== code || !Number.isInteger(room.version) || room.version < 1
      || !Array.isArray(room.seats) || room.seats.length < 2 || room.seats.length > 8
      || room.seats.some((seat) => !seat || typeof seat !== "object" || !Number.isInteger(seat.seatId))) {
      throw Object.assign(new Error("The saved recovery record is invalid"), { status: 422, code: "INVALID_RECOVERY_RECORD" });
    }
    room.protocolVersion = roomProtocolVersion(room.protocolVersion);
    // Firebase omits empty arrays from persisted recovery records.
    room.playtestNotes = Array.isArray(room.playtestNotes) ? room.playtestNotes : [];
    if (room.lifecycle) room.lifecycle.readySeatIds = Array.isArray(room.lifecycle.readySeatIds) ? room.lifecycle.readySeatIds : [];
    room.hostRecoveryKeyHash = decodedHash(record.hostRecoveryKeyHash);
    // Recovery records can outlive optional Commander display fields added in a
    // later release. Normalize those legacy seats before deriving sources.
    room.seats = room.seats.map((seat) => {
      const commanderCount = seat.commanderCount === 2 ? 2 : 1;
      const commanderNames = Array.from({ length: commanderCount }, (_, slot) => typeof seat.commanderNames?.[slot] === "string" ? seat.commanderNames[slot] : "");
      const commanderColors = Array.from({ length: commanderCount }, (_, slot) => Array.isArray(seat.commanderColors?.[slot]) ? seat.commanderColors[slot].filter((color) => COMMANDER_COLORS.has(color)) : []);
      return {
        ...seat,
        commanderCount,
        commanderNames,
        commanderColors,
        commanderDamageReceived: seat.commanderDamageReceived && typeof seat.commanderDamageReceived === "object" ? seat.commanderDamageReceived : {},
        commanderCastCounts: seat.commanderCastCounts && typeof seat.commanderCastCounts === "object" ? seat.commanderCastCounts : {},
        ownerConnectionId: null,
        tokenHash: seat.tokenHash ? decodedHash(seat.tokenHash) : null,
        recentOperationIds: new Map((Array.isArray(seat.recentOperationIds) ? seat.recentOperationIds : []).slice(-MAX_RECENT_OPERATION_IDS).map(id => [id, null])),
      };
    });
    room.lastActiveAt = this.now();
    synchronizeCommanderState(room);
    refreshNextGameStarter(room);
    this.rooms.set(code, room);
    if (!this.finishExpiredElimination(room)) this.schedulePendingFinish(room);
    return room;
  }

  async ensureRoom(roomCode) {
    const code = String(roomCode || "").toUpperCase();
    if (this.rooms.has(code)) return false;
    if (!this.autoRecoverRooms) return false;
    if (this.recoveryLoads.has(code)) return this.recoveryLoads.get(code);
    const loading = (async () => {
      const record = await this.ledger.readRecovery(code);
      if (this.rooms.has(code) || !record?.room) return false;
      this.hydrateRecoveryRecord(code, record);
      return true;
    })().finally(() => this.recoveryLoads.delete(code));
    this.recoveryLoads.set(code, loading);
    return loading;
  }

  async restoreRoom(roomCode, hostRecoveryKey) {
    const code = String(roomCode || "").toUpperCase();
    if (this.rooms.has(code)) return { snapshot: this.snapshot(this.room(code)), restored: false };
    if (typeof hostRecoveryKey !== "string") throw Object.assign(new Error("A host recovery key is required"), { status: 403, code: "HOST_RECOVERY_REQUIRED" });
    const record = await this.ledger.readRecovery(code);
    if (!record?.room || !tokenMatches(hostRecoveryKey, decodedHash(record.hostRecoveryKeyHash))) {
      throw Object.assign(new Error("The host recovery key did not match this room"), { status: 403, code: "HOST_RECOVERY_DENIED" });
    }
    const room = this.hydrateRecoveryRecord(code, record);
    room.version += 1;
    this.recordLedger(room, "room_restored", room.hostSeatId, { restoredAt: this.now() });
    return { snapshot: this.snapshot(room), restored: true };
  }

  async hostArchive(code, connectionId) {
    const room = this.room(code); const { seatId } = this.requireOwner(room, connectionId);
    if (seatId !== room.hostSeatId) throw Object.assign(new Error("Only the host may view saved playtests"), { status: 403, code: "HOST_ONLY" });
    const recaps = await this.ledger.listArchive();
    return { playtests: recaps.filter((recap) => recap.roomCode === room.code).map((recap) => ({ ...recap, notes: recap.notes || [] })) };
  }

  attachStream({ room, connection }, res) {
    connection.streams.add(res);
    res.write(`event: snapshot\ndata: ${JSON.stringify(this.snapshot(room))}\n\n`);
    const keepalive = setInterval(() => res.write(": keepalive\n\n"), this.sseKeepaliveMs);
    keepalive.unref?.();
    this.streamKeepalives.set(res, keepalive);
    return () => {
      clearInterval(this.streamKeepalives.get(res));
      this.streamKeepalives.delete(res);
      connection.streams.delete(res);
    };
  }

  broadcast(room) {
    const payload = `event: snapshot\ndata: ${JSON.stringify(this.snapshot(room))}\n\n`;
    for (const seat of room.seats) {
      if (!seat.ownerConnectionId) continue;
      const connection = this.connections.get(seat.ownerConnectionId);
      if (!connection) continue;
      for (const stream of connection.streams) stream.write(payload);
    }
  }

  closeStreams(connection, reason) {
    for (const stream of connection.streams) {
      clearInterval(this.streamKeepalives.get(stream));
      this.streamKeepalives.delete(stream);
      stream.write(`event: close\ndata: ${JSON.stringify({ reason })}\n\n`);
      stream.end();
    }
    connection.streams.clear();
  }

  expireConnection(connection) {
    this.closeStreams(connection, "expired");
    if (connection.seatKey) {
      const [code, rawSeatId] = connection.seatKey.split(":");
      const room = this.rooms.get(code);
      const seat = room?.seats[Number(rawSeatId)];
      if (seat?.ownerConnectionId === connection.connectionId) {
        seat.ownerConnectionId = null;
        room.version += 1;
        this.broadcast(room);
      }
    }
    this.connections.delete(connection.connectionId);
  }

  sweep() {
    this.tableDeviceActivity.prune();
    const now = this.now();
    for (const connection of [...this.connections.values()]) {
      if (now - connection.lastSeen > this.connectionTtlMs) this.expireConnection(connection);
    }
    for (const [code, room] of this.rooms) {
      this.finishExpiredElimination(room);
      if (now - room.lastActiveAt > this.roomTtlMs) {
        this.completePlaytest(room, now, { incomplete: !room.gameResult });
        for (const seat of room.seats) {
          const connection = this.connections.get(seat.ownerConnectionId);
          if (connection) {
            connection.seatKey = null;
            this.closeStreams(connection, "room_expired");
          }
        }
        this.rooms.delete(code);
      }
    }
  }
}

function createPodConversationAdmission(now = Date.now) {
  const bySubject = new Map();
  let minute = -1, total = 0;
  return ({ subject, operation }) => {
    const current = Math.floor(now() / 60_000);
    if (!Number.isSafeInteger(current) || current < 0) throw new Error('Admission clock unavailable.');
    if (minute !== current) { minute = current; total = 0; bySubject.clear(); }
    if (total >= 1200) return false;
    const budget = bySubject.get(subject) ?? { read: 0, write: 0 };
    const category = ['open', 'history', 'subscribe', 'challengeState', 'attendanceState', 'reportQueue', 'reportOpen', 'openFriendlyChallenge',
      'listFriendlyChallenges', 'openPlayerToPodChallenge', 'listPlayerToPodChallenges', 'reviewPlayerToPodRequest', 'reviewPlayerToPodApproval',
      'privateChallengeCapability', 'privateChallengePreflight', 'privateChallengeRequestReview', 'privateChallengeApprovalReview',
      'privateChallengePending', 'privateChallengeOpen'].includes(operation) ? 'read' : 'write';
    const limit = category === 'read' ? 60 : 20;
    if (budget[category] >= limit) return false;
    budget[category]++;
    total++;
    bySubject.set(subject, budget);
    return true;
  };
}

export function podFriendlyChallengesFromEnvironment(env) {
  return env.APP_ENV === 'staging' && env.POD_CONVERSATION_MODE === 'on' && env.POD_FEED_MODE === 'on'
    && env.POD_FRIENDLY_CHALLENGE_MODE === 'on';
}
export function podPlayerToPodHandoffFromEnvironment(env) {
  return podFriendlyChallengesFromEnvironment(env) && env.POD_PLAYER_TO_POD_HANDOFF_MODE === 'on';
}
export function podToPodHandoffFromEnvironment(env) {
  return podFriendlyChallengesFromEnvironment(env) && env.POD_POD_TO_POD_HANDOFF_MODE === 'on';
}
export function podToPlayerConfigurationFromEnvironment(env) {
  const podToPlayerMode = env.APP_ENV === 'staging' && ['on', 'read'].includes(env.POD_POD_TO_PLAYER_MODE) ? env.POD_POD_TO_PLAYER_MODE : 'off';
  if (podToPlayerMode === 'off') return { podToPlayerMode };
  const value = env.POD_POD_TO_PLAYER_ACTION_KEY;
  return { podToPlayerMode, podToPlayerActionKey: typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? Buffer.from(value, 'hex') : undefined,
    podToPlayerActionKeyId: env.POD_POD_TO_PLAYER_ACTION_KEY_ID };
}

// Only server-selected button checks share the verified subject. Each route
// still decides enrollment and admission, including on later use of a button.
function communityButtons(subject, headers) {
  const check = (path, route, service, admit, options) => {
    const pathname = '/api/community/' + path;
    return route({ req: { method: 'GET', url: pathname, headers }, url: new URL(pathname, 'http://localhost'),
      service, admit, verifySubject: () => subject, ...options });
  };
  const enabled = async (...args) => {
    try {
      const result = await check(...args);
      return result?.status === 200 && result.data?.enabled === true;
    } catch { return false; }
  };
  return { check, enabled };
}

export function createRealtimeServer(options = {}) {
  const appEnv = options.appEnv ?? process.env.APP_ENV ?? "production";
  const renderCommit = process.env.RENDER_GIT_COMMIT ?? "";
  const revision = /^[0-9a-f]{40}$/i.test(renderCommit) ? renderCommit.toLowerCase() : undefined;
  const durableRecoveryEnabled = options.durableRecoveryEnabled ?? (appEnv === "production" && typeof options.ledger?.accessToken === "function");
  const tableDeviceActivity = options.tableDeviceActivity ?? new TableDeviceActivity({
    store: typeof options.ledger?.accessToken === "function" ? options.ledger : null,
    environment: appEnv,
    now: options.now,
  });
  const nominalPodToPlayerMode = ['on', 'read'].includes(options.podToPlayerMode) ? options.podToPlayerMode : 'off';
  const nearbyPodConfigured = Object.hasOwn(options, 'nearbyPodTestManifest');
  const nearbyRequestConfigured = Object.hasOwn(options, 'nearbyRequestTestManifest');
  const nearbyPrivacyConfigured = nearbyPodConfigured || nearbyRequestConfigured;
  const privateFollowConfigured = Object.hasOwn(options, 'privateFollowTestManifest');
  // Staging startup supplies privacy mode even if pilot settings were removed.
  // Only an explicit synthetic rehearsal can expose the scoped routes.
  const pilotRetention = appEnv === 'staging' && Object.hasOwn(options, 'communitySocialRehearsal');
  const registryPrivacyConfigured = nearbyPrivacyConfigured || privateFollowConfigured || pilotRetention;
  const podPrivacyRequired = options.podContentPrivacy !== undefined || nominalPodToPlayerMode !== 'off' || registryPrivacyConfigured;
  const { registry, setups } = options.podContentPrivacy ?? {};
  const validRegistry = registry instanceof PodGroupRegistry;
  const compatiblePodDeletion = domain => validRegistry && domain instanceof Competitions
    && domain.podContentEraser === registry && !domain.identityStore && !domain.scopeStore;
  const podPolicyWritesEnabled = options.podPolicyWritesEnabled !== false;
  const configuredCompetitions = options.competitions ?? (options.competitionStore ? new Competitions({
    store: options.competitionStore, podPolicyWritesEnabled, now: options.now, podOwnershipEnabled: ["staging", "production"].includes(appEnv),
    podContentEraser: validRegistry ? registry : null,
  }) : null);
  // A domain that can repair a Pod without its eraser must not serve that Pod.
  const competitions = !podPrivacyRequired || compatiblePodDeletion(configuredCompetitions) ? configuredCompetitions : null;
  const configuredEraser = options.competitionEraser ?? competitions;
  const competitionEraser = !podPrivacyRequired || compatiblePodDeletion(configuredEraser) ? configuredEraser : null;
  const service = options.service ?? new RoomService({ ...options, tableDeviceActivity, completionEvidenceEnabled: Boolean(competitions), autoRecoverRooms: options.autoRecoverRooms ?? (appEnv === "staging" || durableRecoveryEnabled) });
  const tournaments = competitions ? new Tournaments({ domain: competitions }) : null;
  const competitionTables = competitions ? new CompetitionTables({ domain: competitions, service, ledger: service.ledger, tournaments }) : null;
  if (tournaments) tournaments.tables = competitionTables;
  const lookupCommanderIdentity = options.lookupCommanderIdentity ?? createCommanderIdentityLookup(options.fetchImpl);
  const lookupCard = options.lookupCard ?? createCardLookup(options.fetchImpl);
  const lookupCardInteraction = options.lookupCardInteraction ?? createCardInteractionLookup(options.fetchImpl);
  const allowedOrigin = options.allowedOrigin ?? process.env.ALLOWED_ORIGIN ?? "*";
  const staticDir = options.staticDir ?? null;
  const durableRoomStore = options.durableRoomStore ?? null;
  // Live/optimistic feedback stays immediate. A successful HTTP snapshot waits
  // until this Table's recovery state is saved, including operation-ID deduplication.
  async function roomJson(res, status, body) {
    if (body?.snapshot?.code && typeof service.ledger.waitForRecovery === "function") {
      let timeout;
      try {
        await Promise.race([
          service.ledger.waitForRecovery(body.snapshot.code),
          new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("Recovery save timed out")), 5_000); }),
        ]);
      }
      catch {
        throw Object.assign(new Error("This change could not be confirmed as saved. Reconnect and try again."), {
          status: 503, code: "RECOVERY_SAVE_FAILED",
        });
      } finally { clearTimeout(timeout); }
    }
    return json(res, status, body);
  }
  // A departing tab may have one more tap behind a pending life save.
  // Only the connection that started the save may finish that sequence.
  // Never persist or recreate this permission from a duplicate request.
  const lifeSaves = new WeakMap();
  function adjustRoom(res, code, connectionId, input) {
    const result = service.adjustOwnSeat(code, connectionId, input);
    if (result.deduplicated) return roomJson(res, 200, result);
    const room = service.room(code);
    const { connection, seatId } = service.requireOwner(room, connectionId);
    const saved = roomJson(res, 200, result);
    if (input.counter === 'life' && input.operationId && room.lifecycle?.status === 'playing') {
      lifeSaves.set(connection, { code, seatId, gameId: room.gameId, version: result.snapshot.version, operationId: input.operationId,
        expiresAt: service.now() + 10_000, claimed: false, confirmed: saved.then(() => true, () => false) });
    } else lifeSaves.delete(connection);
    return saved;
  }
  async function adjustAfter(res, code, connectionId, input) {
    const refuse = () => Object.assign(new Error("The earlier life change could not be confirmed for this seat."), {
      status: 409, code: "LIFE_CHANGE_UNCONFIRMED",
    });
    const { connection } = service.requireOwner(service.room(code), connectionId);
    const previous = lifeSaves.get(connection);
    if (!previous || previous.claimed || previous.code !== code || previous.operationId !== input?.afterOperationId
      || typeof input.operationId !== 'string' || input.operationId === previous.operationId) throw refuse();
    previous.claimed = true;
    if (!await previous.confirmed) throw refuse();
    const room = service.room(code);
    const owner = service.requireOwner(room, connectionId);
    // Reclaiming and returning to the same seat must not revive a stale tap.
    if (service.now() >= previous.expiresAt || room.version !== previous.version || owner.connection !== connection
      || owner.seatId !== previous.seatId || previous.gameId !== room.gameId
      || lifeSaves.get(connection) !== previous || room.lifecycle?.status !== 'playing'
      || !owner.seat.recentOperationIds.has(previous.operationId) || owner.seat.recentOperationIds.has(input.operationId)) throw refuse();
    const result = service.adjustOwnSeat(code, connectionId, { counter: 'life', delta: input.delta, operationId: input.operationId });
    lifeSaves.delete(connection);
    return roomJson(res, 200, result);
  }
  const sseClients = new Map();
  // A 16-player event can mean four simultaneous four-player pods behind one
  // venue NAT. Keep abuse protection, but leave enough headroom for every
  // player to hold their one live table stream.
  const maxStreamsPerIp = options.maxStreamsPerIp ?? 32;
  const maxStreamsGlobal = options.maxStreamsGlobal ?? 64;
  const feedbackPortalKey = options.feedbackPortalKey ?? process.env.FEEDBACK_PORTAL_KEY ?? "";
  const appearanceCatalog = options.appearanceCatalog ?? { read: async () => ({ skins: [], assets: [], selected: "__neutral_arc__", gameDefaultLayout: null }), write: async value => value, readAsset: async () => null, writeAsset: async (_id, value) => value, deleteAsset: async () => {} };
  let appearanceMutationTail = Promise.resolve();
  const withAppearanceMutation = async callback => {
    const previous = appearanceMutationTail;
    let release;
    appearanceMutationTail = new Promise(resolve => { release = resolve; });
    await previous;
    try { return await callback(); } finally { release(); }
  };
  const studioReleaseRoute = options.studioReleaseRegistry && createStudioReleaseApi({
    registry: options.studioReleaseRegistry, catalog: appearanceCatalog,
    restrictedSkins: options.appearanceSkins ?? [], startPhoneShare: options.startStudioPhoneShare, listPhoneNetworks: options.listStudioPhoneNetworks,
  });
  const phoneLayoutSessions = new Map();
  const PHONE_LAYOUT_TTL_MS = 2 * 60 * 60 * 1000;
  const readPhoneLayoutSession = (id) => {
    const session = phoneLayoutSessions.get(id);
    if (!session || session.expiresAt < Date.now()) { phoneLayoutSessions.delete(id); throw Object.assign(new Error("That phone layout session has ended. Start a new one in Appearance Studio."), { status: 404, code: "PHONE_LAYOUT_NOT_FOUND" }); }
    return session;
  };
  const accountHistory = options.accountHistory ?? null;
  const accountVerifier = options.accountVerifier ?? null;
  // Retention cleanup stays mounted independently of posting/inbox exposure.
  const communityInbox = validRegistry ? new CommunityInboxStore({ store: registry.store, now: options.now }) : null;
  // Account cleanup uses its own domain even while live competitions are disabled.
  const registryCleanupReady = compatiblePodDeletion(competitionEraser)
    && competitionEraser.store === coordinateCompetitionWrites(registry.store)
    && typeof accountVerifier?.verify === 'function' && typeof accountHistory?.existingAccount === 'function'
    && typeof accountHistory?.isAccountAvailable === 'function' && typeof accountHistory?.store?.read === 'function'
    && typeof accountHistory?.store?.update === 'function';
  const nearbyPodDependenciesReady = registryCleanupReady && compatiblePodDeletion(competitions)
    && competitionEraser.store === competitions.store;
  const privacyDependenciesReady = pilotRetention && !nearbyPrivacyConfigured && !privateFollowConfigured
    ? registryCleanupReady : nearbyPodDependenciesReady;
  const podPrivacyReady = validRegistry && setups instanceof TrackerSetupStore && communityInbox instanceof CommunityInboxStore
    && Boolean(competitionEraser && accountHistory && accountVerifier) && (!registryPrivacyConfigured || privacyDependenciesReady);
  const stagingNearby = appEnv === 'staging' && options.podConversationEnabled === true && options.podFeedEnabled === true
    && podPrivacyReady && nearbyPodDependenciesReady && competitions.podOwnershipEnabled
    ? captureNearbyStagingCohort(options.nearbyStagingCohort) : null;
  const publicScope = scopedPublicGames(stagingNearby, options.publicStagingGames);
  const publicOptions = { appEnv, cohortOnly: Boolean(publicScope) };
  const publicAccounts = publicScope ? { accounts: publicScope.accounts } : null;
  const publicIntroductions = typeof accountVerifier?.verify === 'function' ? createPublicIntroductionService({ ...publicOptions,
    manifest: publicAccounts ?? options.publicIntroductionTestManifest, accountHistory }) : null;
  const introductionReports = createPublicIntroductionReportService({ ...publicOptions, manifest: publicAccounts ?? options.publicIntroductionReportTestManifest,
    accountHistory, publicIntroductions, now: options.now });
  const playingNow = typeof accountVerifier?.verify === 'function' ? createPlayingNowService({ ...publicOptions,
    manifest: publicAccounts ?? options.playingNowTestManifest, accountHistory, now: options.now }) : null;
  const nearbyDiscovery = typeof accountVerifier?.verify === 'function' ? createNearbyDiscovery({ appEnv,
    manifest: stagingNearby ? { accounts: stagingNearby.accounts, areas: stagingNearby.areas } : options.nearbyTestManifest,
    cohortOnly: Boolean(stagingNearby), accountHistory, now: options.now }) : null;
  const stagingAreas = stagingNearby && nearbyDiscovery ? configuredNearbyAreas(stagingNearby.areas) : null;
  const useTownLocation = stagingAreas?.syntheticOnly === false;
  const nativeNearbyLocationTest = appEnv === 'test' && options.nearbyNativeLocationTestEnabled === true && Boolean(nearbyDiscovery);
  const nearbyPlayerReports = createNearbyPlayerReportService({ ...publicOptions, manifest: publicAccounts ?? options.nearbyPlayerReportTestManifest,
    accountHistory, discovery: nearbyDiscovery, reports: (publicScope || appEnv === 'test') && podPrivacyReady ? new NearbyPlayerReports(accountHistory.store) : null,
    now: options.now });
  const nearbyPodDiscovery = createNearbyPodDiscovery({ appEnv, cohortOnly: Boolean(stagingNearby),
    manifest: stagingNearby ? { accounts: stagingNearby.accounts, areas: stagingNearby.areas, pods: stagingNearby.pods } : options.nearbyPodTestManifest,
    podPrivacyReady, accountHistory, competitions, registry, now: options.now });
  const privateFollows = createPrivateFollowService({ ...publicOptions, manifest: publicAccounts ?? options.privateFollowTestManifest, podPrivacyReady,
    accountHistory, registry, publicIntroductions, nearbyPodDiscovery });
  const nearbyPodReportRepository = podPrivacyReady ? new NearbyPodReports(registry.store, registry) : null;
  const nearbyPodReports = createNearbyPodReportService({ ...publicOptions, manifest: publicAccounts ?? options.nearbyPodReportTestManifest,
    accountHistory, discovery: nearbyPodDiscovery, reports: nearbyPodReportRepository, registry, competitions, now: options.now,
    resolvePost: podPolicyWritesEnabled && options.podConversationEnabled === true && options.podFeedEnabled === true ? resolveNearbyPodPost : undefined });
  const nearbyRequests = createNearbyRequestService({ appEnv, cohortOnly: Boolean(stagingNearby), manifest: stagingNearby ?? options.nearbyRequestTestManifest,
    podPrivacyReady, accountHistory, competitions, registry, now: options.now });
  const guests = publicGameGuests(appEnv, publicScope, options.publicGuestMode, accountHistory);
  const publicComePlay = createPublicComePlayService({ ...publicOptions, guests,
    manifest: publicScope ? { accounts: publicScope.accounts, plans: publicScope.plans } : options.publicComePlayTestManifest,
    browseManifest: publicScope ? { areas: publicScope.areas } : options.publicComePlayBrowseTestManifest,
    areasAllowed: publicScope ? stagingAreas.areas : undefined,
    tournamentManifest: publicScope ? { links: publicScope.links } : appEnv === 'test' ? options.publicComePlayTournamentTestManifest : undefined,
    podPrivacyReady: podPrivacyReady && nearbyPodDependenciesReady,
    accountHistory, competitions, registry, now: options.now });
  // Retained reports must remain exportable and erasable in staging privacy mode.
  const comePlayReportRepository = podPrivacyReady && ['test', 'staging'].includes(appEnv)
    ? registry.comePlayReports : null;
  const comePlayReports = createComePlayReportService({ ...publicOptions, guests, manifest: publicAccounts ?? options.publicComePlayReportTestManifest, accountHistory,
    registry, publications: publicComePlay, reports: comePlayReportRepository, now: options.now });
  const publicReview = createPublicReportReview({ appEnv, publicScope, accountHistory, services: {
    introduction: introductionReports, 'come-play': comePlayReports,
    'nearby-player': nearbyPlayerReports, 'nearby-pod': nearbyPodReports,
  } });
  const pushDevices = !podPrivacyReady ? null : appEnv === 'test' ? new CommunityPushFixtureDevices(registry.store, options.now)
    : appEnv === 'staging' ? new CommunityWebPushDevices(accountHistory.store, options.now) : null;
  const socialData = (appEnv === 'test' || pilotRetention) && podPrivacyReady ? socialAccountData(accountHistory.store) : null;
  const exportPersonal = async (accountId, pages) => {
    const personal = await accountHistory.export(accountId, pages);
    const [reports, podReports, push] = await Promise.all([
      comePlayReportRepository?.export(accountId, pages && (cursor => { pages.publicComePlayReports = cursor; })) ?? [],
      nearbyPodReportRepository?.export(accountId, pages && (cursor => { pages.nearbyPodReports = cursor; })) ?? [],
      pushDevices?.export(accountId)]);
    const social = socialData ? await socialData.export(accountId, pages) : {};
    return reports.length || podReports.length || push || Object.keys(social).length ? { ...personal, preferences: { ...personal.preferences, ...social,
      ...(reports.length ? { publicComePlayReports: reports } : {}), ...(podReports.length ? { nearbyPodReports: podReports } : {}),
      ...(push ? { communityPush: push } : {}) } } : personal;
  };
  const podContentExport = podPrivacyReady ? new PodGroupOwnedExportService({ accountHistory, registry }) : null;
  const communityInboxExport = podPrivacyReady ? new CommunityInboxOwnedExportService({ accountHistory, inbox: communityInbox }) : null;
  const communityUpdatesEnabled = options.communityUpdatesEnabled === true && podPrivacyReady && Boolean(competitions);
  const communityUpdatesDeliveryEnabled = communityUpdatesEnabled && options.communityUpdatesDeliveryEnabled !== false;
  const communityUpdatesDeliveryPaused = communityUpdatesEnabled && !communityUpdatesDeliveryEnabled;
  const admitCommunityUpdates = createPodConversationAdmission(options.now);
  const personalExportAuthority = podContentExport ? new ExistingAccountAuthority({ accountHistory }) : null;
  const conversationEnabled = options.podConversationEnabled === true && podPrivacyReady && Boolean(competitions);
  const challengeEnabled = conversationEnabled && options.podChallengesEnabled === true;
  const scopedChallengeAccess = conversationEnabled && options.podScopedChallengeAccessEnabled === true
    && competitions.podOwnershipEnabled && competitions.store === coordinateCompetitionWrites(registry.store)
    ? new PodScopedChallengeAccess({ accountHistory, competitions, registry }) : null;
  const invitationBlocks = podPrivacyReady ? new MeetupInvitationBlocks(accountHistory.store, { podPolicyWritesEnabled }) : undefined;
  const privateChallengeReady = nominalPodToPlayerMode !== 'off' && ['staging', 'test'].includes(appEnv) && podPrivacyReady
    && competitions instanceof Competitions && competitions.store === coordinateCompetitionWrites(registry.store)
    && competitionEraser.store === competitions.store
    && typeof accountVerifier?.verify === 'function' && typeof accountHistory?.existingAccount === 'function'
    && typeof accountHistory?.isAccountAvailable === 'function' && typeof accountHistory?.store?.read === 'function'
    && typeof accountHistory?.store?.update === 'function';
  const privateChallengeEnvelope = privateChallengeReady ? new PodToPlayerActionEnvelope({ enabled: true,
    key: options.podToPlayerActionKey, keyId: options.podToPlayerActionKeyId }) : new PodToPlayerActionEnvelope();
  const privateChallenges = privateChallengeEnvelope.enabled
    ? new PodToPlayerChallenges({ accountHistory, competitions, registry, invitationBlocks }) : null;
  const privateChallengeMode = privateChallenges ? nominalPodToPlayerMode : 'off';
  const feedEnabled = options.podFeedEnabled === true && podPrivacyReady && Boolean(competitions);
  const friendlyEnabled = scopedChallengeAccess && feedEnabled && options.podFriendlyChallengesEnabled === true;
  const challengeDelivery = friendlyEnabled && communityUpdatesEnabled
    ? new CommunityFriendlyChallengeDelivery({ registry, inbox: communityInbox, access: scopedChallengeAccess,
      invitationBlocks, acceptNew: communityUpdatesDeliveryEnabled }) : undefined;
  const friendlyChallenges = friendlyEnabled
    ? new PodFriendlyChallenges({ access: scopedChallengeAccess, registry, invitationBlocks, challengeDelivery }) : null;
  const playerToPodHandoffEnabled = Boolean(friendlyEnabled && options.podPlayerToPodHandoffEnabled === true);
  const playerToPodFactoryEnabled = Boolean(friendlyEnabled && options.podPlayerToPodChallengesEnabled === true);
  const playerToPodChallenges = playerToPodHandoffEnabled || playerToPodFactoryEnabled
    ? new PodPlayerToPodChallenges({ accountHistory, competitions, registry, invitationBlocks, scopedChallengeAccess, handoffEnabled: playerToPodHandoffEnabled }) : null;
  const podToPodHandoffEnabled = Boolean(friendlyEnabled && options.podToPodHandoffEnabled === true);
  // The raw synthetic factory never advertises the browser handoff capability.
  const podToPodChallenges = podToPodHandoffEnabled || friendlyEnabled && options.podToPodChallengesEnabled === true
    ? new PodPlayerToPodChallenges({ accountHistory, competitions, registry, invitationBlocks, scopedChallengeAccess,
      handoffEnabled: true, direction: 'pod-to-pod' }) : null;
  const gameStoriesEnabled = feedEnabled && options.podGameStoriesEnabled === true;
  const gameStories = gameStoriesEnabled ? new PodGameStorySources({ accountHistory }) : undefined;
  const deckNotes = gameStoriesEnabled ? new DeckFieldNoteSources({ accountHistory }) : undefined;
  // A delivery pause retains the exact opener and recovers existing jobs even
  // when their original posting surfaces are hidden.
  const replyDelivery = communityUpdatesEnabled && (feedEnabled || communityUpdatesDeliveryPaused)
    ? new CommunityReplyDelivery({ registry, inbox: communityInbox, accountHistory, competitions, invitationBlocks, now: options.now,
      acceptNew: communityUpdatesDeliveryEnabled }) : undefined;
  const invitationDelivery = communityUpdatesEnabled && (challengeEnabled || communityUpdatesDeliveryPaused)
    ? new CommunityInvitationDelivery({ registry, inbox: communityInbox, accountHistory, competitions, invitationBlocks, now: options.now }) : undefined;
  const meetupAnnouncementDelivery = communityUpdatesEnabled && (conversationEnabled || communityUpdatesDeliveryPaused)
    ? new CommunityMeetupAnnouncementDelivery({ registry, inbox: communityInbox, accountHistory, competitions, invitationBlocks }) : undefined;
  const mentionsConfigured = appEnv === 'staging' && options.communityMentionsEnabled === true
    || appEnv === 'test' && options.communityMentionsTestEnabled === true;
  // Read mode can recover committed notices while their posting surfaces are hidden.
  const mentionRecovery = mentionsConfigured && nearbyPodDependenciesReady
    && (communityUpdatesDeliveryPaused || communityUpdatesDeliveryEnabled && conversationEnabled && feedEnabled)
    ? new CommunityMentionDelivery({ registry, inbox: communityInbox, accountHistory, competitions, invitationBlocks }) : undefined;
  const mentionDelivery = communityUpdatesDeliveryEnabled ? mentionRecovery : undefined;
  const nearbySeats = (stagingNearby || options.nearbyPlannedAttendanceTestEnabled === true) && nearbyRequests;
  const publicSeats = (publicScope || appEnv === 'test' && options.publicAttendanceTestEnabled === true) && publicComePlay;
  const readNearbyAttendanceInvite = nearbySeats || publicSeats ? (id, accountId) => id.startsWith('come_play_')
    ? publicSeats ? publicSeats.readAttendanceGrant(id, accountId) : null
    : nearbySeats ? nearbySeats.readPlannedAttendanceInvite(id, accountId) : null : undefined;
  const externalAttendance = createExternalAttendance({ appEnv, enabled: conversationEnabled, cohortOnly: Boolean(stagingNearby),
    manifest: stagingNearby ? { accounts: stagingNearby.accounts } : options.externalAttendanceTestManifest,
    accountHistory, competitions, registry, guests: publicSeats ? guests : null, readNearbyInvite: readNearbyAttendanceInvite });
  if (externalAttendance && nearbySeats) nearbyRequests.enablePlannedAttendance(accountId => externalAttendance.allowsAccount(accountId));
  const podPageCursor = feedEnabled ? createCommunityPodCursor(options.communityPodCursorKey) : undefined;
  const liveAudience = invitationBlocks && (conversationEnabled || feedEnabled) ? createPodLiveAudience(invitationBlocks,
    createPodAudienceReceipts(options.podAudienceReceiptKey)) : undefined;
  const podConversation = conversationEnabled || feedEnabled || communityUpdatesEnabled ? new PodGroupService({ accountHistory, competitions, registry, liveAudience,
    replyDelivery, mentionDelivery, invitationDelivery: communityUpdatesDeliveryEnabled ? invitationDelivery : undefined,
    meetupAnnouncementDelivery: communityUpdatesDeliveryEnabled ? meetupAnnouncementDelivery : undefined,
    invitationBlocks, gameStories, deckNotes, externalAttendanceEnabled: Boolean(externalAttendance), readNearbyAttendanceInvite,
    allowFixtureAttendanceInvites: appEnv === 'test',
    authorizeExternalAttendance: stagingNearby ? (subject, target, podId, planId) =>
      stagingNearby.accounts.some(account => account.providerSubject === subject && account.accountId === target)
      && stagingNearby.plans.some(plan => plan.podId === podId && plan.planId === planId) : undefined,
    publishRemoval: event => podLive.publish(event) }) : null;
  const storeReferences = typeof accountVerifier?.verify === 'function' ? createStoreReferences({ appEnv,
    manifest: options.storeReferenceTestManifest, authority: options.storeReferenceAuthority, accountHistory, competitions, registry,
    groups: feedEnabled && conversationEnabled ? podConversation : null }) : null;
  const communityUpdates = communityUpdatesEnabled ? new CommunityInboxService({ accountHistory, inbox: communityInbox,
    groups: podConversation, competitions, invitationDelivery, meetupAnnouncementDelivery, challengeDelivery, friendlyChallenges, mentionDelivery }) : null;
  const webPush = stagingNearby && communityUpdatesDeliveryEnabled ? createCommunityWebPush({
    accounts: stagingNearby.accounts, devices: pushDevices, inbox: communityInbox, accountHistory, transport: options.webPushTransport }) : null;
  if (webPush) communityInbox.notifyDevice = webPush.notify;
  const communityPush = webPush ?? createCommunityPushFixture({ appEnv, enabled: communityUpdatesDeliveryEnabled, manifest: options.communityPushTestManifest,
    fixture: options.communityPushTestFixture, devices: pushDevices, accountHistory, inbox: communityInbox, groups: podConversation });
  const admitPodConversation = createPodConversationAdmission(options.now);
  const admitMeetupBlocks = createPodConversationAdmission(options.now);
  const admitPrivateChallenges = createPodConversationAdmission(options.now);
  const admitSocial = createPodConversationAdmission(options.now);
  const admitNearby = createPodConversationAdmission(options.now);
  const admitStoreReferences = createPodConversationAdmission(options.now);
  const admitPrivateFollows = createPodConversationAdmission(options.now);
  const admitPublicReview = createPodConversationAdmission(options.now);
  const admitPublicComePlay = createPodConversationAdmission(options.now);
  const admitPlayingNow = createPodConversationAdmission(options.now);
  const admitExternalAttendance = createPodConversationAdmission(options.now);
  const admitIntroductionReports = createPodConversationAdmission(options.now);
  const admitNearbyPlayerReports = createPodConversationAdmission(options.now);
  const admitNearbyPodReports = createPodConversationAdmission(options.now);
  let accountDeletion;
  const accountIdentity = async (req) => {
    if (!accountHistory || !accountVerifier) throw Object.assign(new Error("Personal history is not configured yet"), { status: 503, code: "ACCOUNT_NOT_CONFIGURED" });
    const token = /^Bearer (.+)$/i.exec(String(req.headers.authorization || ""))?.[1];
    return accountVerifier.verify(token);
  };
  const verifyPodSubject = async request => (await accountIdentity(request)).providerSubject;
  const friendlyLive = createFriendlyChallengeLive({ service: friendlyChallenges, verifySubject: verifyPodSubject,
    readJson, admit: admitPodConversation });
  const pilotActive = pilotRetention && options.communitySocialRehearsal === 'on'
    && stagingAreas?.syntheticOnly === true && nearbyDiscovery?.cohortOnly === true;
  if (pilotActive) {
    const pods = new Set(stagingNearby.pods);
    const plans = stagingNearby.plans;
    Object.defineProperty(nearbyDiscovery, 'socialScope', { value: Object.freeze({
      extendedMatching: true,
      allowsPod: podId => pods.has(podId),
      allowsPlan: (podId, planId) => plans.some(plan => plan.podId === podId && plan.planId === planId),
    }) });
  }
  const socialRequested = pilotActive || appEnv === 'test' && options.communitySocialTestEnabled === true;
  const communitySocial = socialData && socialRequested && nearbyDiscovery && feedEnabled && conversationEnabled
    ? createCommunitySocial(nearbyDiscovery, options.now, competitions, podConversation, options.deckRating) : null;
  const recheckNearbyPod = createSocialRechecks({ interval: options.nearbyPodRecheckMs });
  const recheckPodFeed = createSocialRechecks({ interval: options.podFeedRecheckMs });
  const recheckPodReport = createSocialRechecks({ interval: options.podReportRecheckMs });
  const recheckSocial = communitySocial && createSocialRechecks({ interval: options.communitySocialRecheckMs });
  if (communitySocial) {
    nearbyDiscovery.availability = communitySocial.availability;
    if (nearbyRequests) nearbyRequests.players.availability = communitySocial.availability;
  } else if (pilotRetention && stagingNearby && nearbyDiscovery) {
    // A privacy-only restart cannot restore a paused listing early. Suppress
    // positive statuses and deck positions outside the active pilot.
    const retained = new CommunityAvailability(accountHistory.store, nearbyDiscovery, options.now);
    const availability = {
      watch: account => retained.watch(account),
      permits: accounts => retained.permits(accounts),
      mode: async (account, guards) => await retained.mode(account, guards) === 'unavailable' ? 'unavailable' : 'normal',
      status: async (account, guards) => ({ mode: await availability.mode(account, guards) }),
    };
    nearbyDiscovery.availability = availability;
    if (nearbyRequests) nearbyRequests.players.availability = availability;
  }
  const nearbyPodPosts = podPolicyWritesEnabled && nearbyPodDiscovery && feedEnabled && conversationEnabled
    ? createNearbyPodPosts(nearbyPodDiscovery, podConversation, event => podLive.publish(event)) : null;
  const podLive = createPodGroupLive({ service: podConversation, liveAudience, verifySubject: verifyPodSubject,
    recheck: createSocialRechecks({ interval: options.podLiveRecheckMs }),
    readJson, admit: admitPodConversation, enabled: surface => surface === 'discussions' ? feedEnabled && conversationEnabled
      : surface === 'feed' ? feedEnabled : conversationEnabled });
  const account = async (req) => {
    const identity = await accountIdentity(req);
    return accountHistory.ensureAccount(identity.providerSubject);
  };
  const earnedSkins = new Map((options.appearanceSkins ?? [])
    .filter(skin => isAchievementSkin(skin.id))
    .map(skin => [skin.id, { ...skin, achievement: SKIN_ACHIEVEMENTS[skin.id] }]));
  const skinNamesByAchievement = new Map([...earnedSkins.values()].map(skin => [skin.achievement.id, skin.name]));
  const appearanceAchievementIds = [...skinNamesByAchievement.keys()];
  const collectionAwardIds = [...appearanceAchievementIds, ...[...earnedSkins.keys()].flatMap(id =>
    (SKIN_PREREQUISITES[id] || []).map(step => step.id))];
  const studioReleases = async () => describeStudioRewards(await options.studioRewardSkins?.() ?? []);
  const reservedStudioSkins = async () => options.studioReservedSkins ? options.studioReservedSkins() : (await studioReleases()).map(item => item.skin);
  // Only Studio-generated IDs can have a release. Bundled rewards and the two
  // built-in starters remain available if the separate release index is offline.
  const findStudioReward = async id => {
    if (typeof id !== 'string' || !id.startsWith('skin-') || isAchievementSkin(id) || isInvitationSkin(id)) return undefined;
    return (await studioReleases()).find(reward => reward.id === id);
  };
  const playerCatalogSkins = async catalog => {
    try {
      return publishedGameSkins(catalog ?? await appearanceCatalog.read(), await reservedStudioSkins());
    } catch {
      // A catalog entry may reference reserved artwork. Only the fixed starters
      // can be listed without checking both stores.
      return STARTER_SKINS;
    }
  };
  const hasPlayerCatalogSkin = async id => STARTER_SKINS.some(skin => skin.id === id)
    || (await playerCatalogSkins()).some(skin => skin.id === id);
  const studioOwned = async (accountId, release) => {
    const [choice] = await accountHistory.studioSkinChoices(accountId, [release]);
    return choice && choice.state !== 'locked';
  };
  const profileSkinChoices = async (accountId) => {
    const releases = await studioReleases().catch(() => []);
    if (!earnedSkins.size && !releases.length) return {};
    const awards = await accountHistory.earnedSkinAwards(accountId, collectionAwardIds);
    const custom = releases.length ? await accountHistory.studioSkinChoices(accountId, releases) : [];
    return { skins: [...earnedSkins.values()].map(({ id, name, achievement }) => ({
      id, name, achievement, state: awards[achievement.id] ?? "locked",
      ...(SKIN_PREREQUISITES[id] ? { progress: SKIN_PREREQUISITES[id].map(({ id, title, detail }) => ({ id, title, detail, earned: Boolean(awards[id]) })) } : {}),
    })).concat(custom) };
  };
  const requireEarnedSkin = async (req, skin) => {
    const accountId = await account(req);
    const awardId = skin.achievement.id;
    const awards = await accountHistory.earnedSkinAwards(accountId, [awardId]);
    return Boolean(awards[awardId]);
  };
  const earnedTableSkinNameFor = async (req, value) => {
    if (value == null || value === '') return undefined;
    if (typeof value !== 'string') throw Object.assign(new Error('Choose an available published skin.'), { status: 400, code: 'INVALID_INPUT' });
    if (isInvitationSkin(String(value ?? ""))) {
      throw Object.assign(new Error("This skin is reserved for a future invitation release."), { status: 403, code: "SKIN_LOCKED" });
    }
    const release = await findStudioReward(value);
    if (release) {
      if (await studioOwned(await account(req), release)) return release.skin.name;
      throw Object.assign(new Error("Earn this skin before sharing it with the table."), {status: 403, code: 'SKIN_LOCKED'});
    }
    if (!isAchievementSkin(value)) {
      if (!await hasPlayerCatalogSkin(value)) throw Object.assign(new Error('Choose an available published skin.'), { status: 400, code: 'INVALID_INPUT' });
      return undefined;
    }
    const skin = earnedSkins.get(value);
    if (!skin) throw Object.assign(new Error("Choose an available skin."), { status: 400, code: "INVALID_INPUT" });
    if (!await requireEarnedSkin(req, skin)) {
      throw Object.assign(new Error("Earn this skin before sharing it with the table."), { status: 403, code: "SKIN_LOCKED" });
    }
    return skin.name;
  };
  const feedbackKeyMatches = (provided) => {
    if (!feedbackPortalKey) throw Object.assign(new Error("The feedback inbox is not configured yet"), { status: 503, code: "FEEDBACK_NOT_CONFIGURED" });
    if (typeof provided !== "string" || provided.length !== feedbackPortalKey.length || !timingSafeEqual(Buffer.from(provided), Buffer.from(feedbackPortalKey))) throw Object.assign(new Error("That feedback key did not match"), { status: 403, code: "FEEDBACK_DENIED" });
  };
  const server = createServer(async (req, res) => {
    const cors = {
      "access-control-allow-origin": allowedOrigin,
      "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
      "access-control-allow-headers": "content-type,x-connection-id,x-feedback-portal-key,authorization,x-event-token,x-event-viewer-token,x-account-target",
    };
    // Keep the event build embeddable only by itself and avoid browser defaults
    // that can expose structured API responses in an unexpected context. CSP is
    // intentionally deferred because the app's Firebase popup/import flow needs
    // an end-to-end browser compatibility pass before it can be made strict.
    const securityHeaders = {
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "permissions-policy": permissionsPolicy + "()",
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, { ...cors, ...securityHeaders });
      return res.end();
    }
    Object.entries(cors).forEach(([key, value]) => res.setHeader(key, value));
    Object.entries(securityHeaders).forEach(([key, value]) => res.setHeader(key, value));
    let parts;
    try {
      const url = new URL(req.url, "http://localhost");
      parts = url.pathname.split("/").filter(Boolean);
      const localNearbyLocationFixture = nativeNearbyLocationTest
        && req.socket.localAddress === '127.0.0.1' && req.socket.remoteAddress === '127.0.0.1'
        && req.headers.host === '127.0.0.1:' + req.socket.localPort
        && !Object.keys(req.headers).some(key => key === 'via' || key === 'forwarded' || key.startsWith('x-forwarded-') || key === 'x-real-ip');
      // Studio embeds only this read-only, local-fixture document. Normal game
      // pages, developer pages, API responses and preflights remain unframeable.
      if (req.method === "GET" && url.pathname === "/index.html" && url.searchParams.get("appearance-preview") === "1") {
        res.setHeader("x-frame-options", "SAMEORIGIN");
        res.setHeader("content-security-policy", "frame-ancestors 'self'");
      }
      const connectionId = req.headers["x-connection-id"];
      if (url.pathname.startsWith('/api/community/external-attendance') || req.url.startsWith('/api/community/external-attendance')) {
        const attendance = await externalAttendanceRoute({ req, url, service: externalAttendance, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitExternalAttendance });
        return json(res, attendance.status, attendance.data, attendance.headers);
      }
      if (url.pathname.startsWith('/api/community/report-review') || req.url.startsWith('/api/community/report-review')) {
        const result = await publicReportReviewRoute({ req, url, review: publicReview, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitPublicReview });
        return json(res, result.status, result.data, result.headers);
      }
      const sendPublicResponse = result => {
        let data = result.data;
        if (publicScope && result.status === 200 && data?.syntheticOnly === true && req.url.endsWith('/capability')) {
          data = { ...data, syntheticOnly: false };
          if (req.url === '/api/community/come-play/browse/capability') {
            data.areas = stagingAreas.areas.map(({ id, label }) => ({ id, label }));
          }
        }
        return json(res, result.status, data, result.headers);
      };
      if (url.pathname.startsWith('/api/community/introduction-reports') || req.url.startsWith('/api/community/introduction-reports')) {
        const report = await publicIntroductionReportRoute({ req, url, service: introductionReports, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitIntroductionReports });
        return sendPublicResponse(report);
      }
      if (url.pathname.startsWith('/api/community/playing-now') || req.url.startsWith('/api/community/playing-now')) {
        const declaration = await playingNowRoute({ req, url, service: playingNow, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitPlayingNow });
        if (declaration) return sendPublicResponse(declaration);
      }
      if (url.pathname.startsWith('/api/community/come-play-reports') || req.url.startsWith('/api/community/come-play-reports')) {
        const report = await publicComePlayReportRoute({ req, url, service: comePlayReports, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitPublicComePlay });
        return sendPublicResponse(report);
      }
      if (url.pathname.startsWith('/api/community/come-play') || req.url.startsWith('/api/community/come-play')) {
        const announcement = await publicComePlayRoute({ req, url, service: publicComePlay, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitPublicComePlay });
        if (announcement) return sendPublicResponse(announcement);
      }
      if (url.pathname.startsWith('/api/community/follows') || req.url.startsWith('/api/community/follows')) {
        const follow = await privateFollowRoute({ req, url, service: privateFollows, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitPrivateFollows });
        if (follow) return sendPublicResponse(follow);
      }
      if (url.pathname.startsWith('/api/community/store-references') || req.url.startsWith('/api/community/store-references')) {
        const storeReference = await storeReferenceRoute({ req, url, service: storeReferences, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitStoreReferences });
        if (storeReference) return json(res, storeReference.status, storeReference.data, storeReference.headers);
      }
      if (req.headers['x-event-viewer-token'] !== undefined && !url.pathname.startsWith('/api/competitions/')) {
        throw Object.assign(new Error('Spectator access is read-only and limited to its event board.'), { status: 403, code: 'SPECTATOR_READ_ONLY' });
      }
      if (url.pathname === '/api/community/home/capabilities') {
        const headers = { 'cache-control': 'no-store' };
        const denied = status => json(res, status, { error: { code: 'HOME_UNAVAILABLE' } }, headers);
        if (req.method !== 'GET' || req.url !== url.pathname || req.headers['transfer-encoding'] !== undefined
          || Number(req.headers['content-length'] ?? 0) !== 0) return denied(400);
        if (req.headers['x-event-token'] !== undefined) return denied(403);
        if (!privateChallenges && !nearbyDiscovery && !publicIntroductions && !playingNow) return denied(404);
        let subject;
        try { subject = await verifyPodSubject(req); }
        catch (cause) { return denied(cause?.status === 401 ? 401 : 503); }
        if (typeof subject !== 'string' || !subject.trim()) return denied(401);
        const { enabled } = communityButtons(subject, req.headers);
        const [challenges, nearby, introductions, now] = await Promise.all([
          enabled('private-challenges/capability', podToPlayerRoute, privateChallenges, admitPrivateChallenges,
            { mode: privateChallengeMode, envelope: privateChallengeEnvelope }),
          enabled('nearby/capability', nearbyRoute, nearbyDiscovery, admitNearby),
          enabled('introductions/capability', publicIntroductionRoute, publicIntroductions, admitNearby),
          enabled('playing-now/capability', playingNowRoute, playingNow, admitPlayingNow),
        ]);
        return json(res, 200, { challenges, nearby, introductions, playingNow: now }, headers);
      }
      if (studioReleaseRoute && (url.pathname.startsWith('/api/appearance-studio/releases/')
        || url.pathname.startsWith('/api/skin-release-proof/') || url.pathname.startsWith('/api/studio-playtests/'))) {
        const scheme = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
        const response = await studioReleaseRoute({req,url,parts,origin: scheme + '://' + req.headers.host,
          authorize: () => feedbackKeyMatches(req.headers['x-feedback-portal-key']), readBody: limit => readJson(req,limit)});
        return json(res,response.status,response.data);
      }
      if (url.pathname.startsWith('/api/community/introductions') || req.url.startsWith('/api/community/introductions')) {
        const introduction = await publicIntroductionRoute({ req, url, service: publicIntroductions, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitNearby });
        if (introduction) return sendPublicResponse(introduction);
      }
      if (url.pathname.startsWith('/api/community/social/') || req.url.startsWith('/api/community/social/')) {
        let check;
        const handleSocial = watchAccess => communitySocialRoute({ req, url, service: communitySocial, watchAccess,
          onRecheck: read => { check = read; },
          verifySubject: verifyPodSubject, readBody: limit => readJson(req, limit), admit: admitSocial });
        if (communitySocial && req.method === 'POST' && isCommunitySocialStream(req.url)
          && req.headers.accept === 'text/event-stream') {
          if (options.deckRating && url.pathname === '/api/community/social/deck-list') {
            res.setHeader('x-fivefold-rating', '1');
          }
          const result = await podLive.openFeed(req, res, handleSocial, retire =>
            check && recheckSocial(check, retire));
          if (result !== true) sendPublicResponse(result);
          return;
        }
        return sendPublicResponse(await handleSocial());
      }
      if (url.pathname.startsWith('/api/community/nearby/player-reports') || req.url.startsWith('/api/community/nearby/player-reports')) {
        const report = await nearbyPlayerReportRoute({ req, url, service: nearbyPlayerReports, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitNearbyPlayerReports });
        return sendPublicResponse(report);
      }
      if (url.pathname.startsWith('/api/community/nearby/pod-reports') || req.url.startsWith('/api/community/nearby/pod-reports')) {
        let check;
        const handleReport = watchAccess => nearbyPodReportRoute({ req, url, service: nearbyPodReports, watchAccess, onRecheck: read => { check = read; },
          verifySubject: verifyPodSubject, readBody: limit => readJson(req, limit), admit: admitNearbyPodReports });
        if (nearbyPodPosts && req.method === 'POST' && req.url === '/api/community/nearby/pod-reports/context'
          && req.headers.accept === 'text/event-stream') {
          const result = await podLive.openFeed(req, res, handleReport, retire => check && recheckNearbyPod(check, retire));
          if (result !== true) sendPublicResponse(result);
          return;
        }
        return sendPublicResponse(await handleReport());
      }
      if (url.pathname.startsWith('/api/community/nearby/requests') || req.url.startsWith('/api/community/nearby/requests')) {
        const nearby = await nearbyRequestRoute({ req, url, service: nearbyRequests, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitNearby });
        if (nearby) {
          if (useTownLocation && nearby.data?.syntheticOnly === true) nearby.data = { enabled: true, syntheticOnly: false };
          return json(res, nearby.status, nearby.data, nearby.headers);
        }
      }
      if (url.pathname.startsWith('/api/community/nearby/pods') || req.url.startsWith('/api/community/nearby/pods')) {
        let check;
        const handlePods = watchAccess => nearbyPodRoute({ req, url, service: nearbyPodDiscovery, posts: nearbyPodPosts,
          watchAccess, onRecheck: read => { check = read; }, verifySubject: verifyPodSubject, readBody: limit => readJson(req, limit), admit: admitNearby });
        if (nearbyPodPosts && req.method === 'POST' && req.url === '/api/community/nearby/pods/posts'
          && req.headers.accept === 'text/event-stream') {
          const result = await podLive.openFeed(req, res, handlePods, retire => check && recheckNearbyPod(check, retire));
          if (result !== true) json(res, result.status, result.data, result.headers);
          return;
        }
        const nearby = await handlePods();
        if (nearby) {
          if (useTownLocation && nearby.data?.syntheticOnly === true) nearby.data = { enabled: true, syntheticOnly: false };
          return json(res, nearby.status, nearby.data, nearby.headers);
        }
      }
      if (url.pathname.startsWith('/api/community/nearby') || req.url.startsWith('/api/community/nearby')) {
        const visit = async subject => {
          const { check, enabled } = communityButtons(subject, req.headers);
          // Requests controls both Challenge and Block. Only a disabled route
          // may be treated as absent when opening the list.
          const requests = await check('nearby/requests/capability', nearbyRequestRoute, nearbyRequests, admitNearby);
          if (requests.status !== 200 && requests.status !== 404) return requests;
          const pods = await enabled('nearby/pods/capability', nearbyPodRoute, nearbyPodDiscovery, admitNearby);
          const controls = {
            requests: requests.status === 200 && requests.data.enabled === true, pods,
            playerReports: await enabled('nearby/player-reports/capability', nearbyPlayerReportRoute, nearbyPlayerReports, admitNearbyPlayerReports),
            podReports: pods && await enabled('nearby/pod-reports/capability', nearbyPodReportRoute, nearbyPodReports, admitNearbyPodReports),
            podFollows: pods && await enabled('follows/pod-capability', privateFollowRoute, privateFollows, admitPrivateFollows),
          };
          return { status: 200, data: { discovery: { enabled: true, ...(stagingAreas ?? { syntheticOnly: true }) }, controls } };
        };
        const nearby = await nearbyRoute({ req, url, service: nearbyDiscovery,
          matchingEnabled: podPolicyWritesEnabled || Boolean(communitySocial), verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitNearby, visit, friends: communitySocial?.friends });
        if (nearby) {
          const capability = req.url === '/api/community/nearby/capability';
          if (req.method === 'GET' && nearby.status === 200 && (capability || nearby.data?.data?.discovery)) {
            if (capability && stagingAreas) nearby.data = { enabled: true, ...stagingAreas };
            if (localNearbyLocationFixture || useTownLocation) nearby.headers['x-nearby-native-location'] = '1';
          }
          return json(res, nearby.status, nearby.data, nearby.headers);
        }
      }
      if (url.pathname.startsWith('/api/community/private-challenges') || req.url.startsWith('/api/community/private-challenges')) {
        const privateResponse = await podToPlayerRoute({ req, url, mode: privateChallengeMode, service: privateChallenges,
          envelope: privateChallengeEnvelope, verifySubject: verifyPodSubject, readBody: limit => readJson(req, limit), admit: admitPrivateChallenges });
        if (privateResponse) return json(res, privateResponse.status, privateResponse.data, privateResponse.headers);
      }
      if (url.pathname.startsWith('/api/community/updates/push') || req.url.startsWith('/api/community/updates/push')) {
        const push = await communityPushFixtureRoute({ req, url, service: communityPush, verifySubject: verifyPodSubject,
          readBody: limit => readJson(req, limit), admit: admitCommunityUpdates });
        return json(res, push.status, push.data, push.headers);
      }
      if (url.pathname.startsWith('/api/community/updates') || req.url.startsWith('/api/community/updates')) {
        const updates = await communityInboxRoute({ req, url, enabled: communityUpdatesEnabled, service: communityUpdates,
          verifySubject: verifyPodSubject, readBody: limit => readJson(req, limit), admit: admitCommunityUpdates });
        if (updates) {
          if (updates.status === 204) { res.writeHead(204, updates.headers); return res.end(); }
          return json(res, updates.status, updates.data, updates.headers);
        }
      }
      if (url.pathname.startsWith('/api/competitions/') || url.pathname === '/api/community/feed') {
        // A scoped event viewer keeps the same denial as the ordinary competition router.
        if (req.headers['x-event-viewer-token'] === undefined) {
          if (await friendlyLive.route(req, res, url) || await podLive.route(req, res, url)) return;
          let reportCheck, feedCheck;
          const handleGroup = watchAccess => podGroupRoute({ req, url, watchAccess, podPageCursor,
            onFeedCheck: check => { feedCheck = check; },
            onReportCheck: check => { reportCheck = check; }, enabled: conversationEnabled, feedEnabled, challengeEnabled, scopedChallengeAccess,
            friendlyChallenges, playerToPodChallenges, podToPodChallenges, podToPodHandoffEnabled, playerToPodHandoffEnabled, playerToPodFactoryEnabled, gameStoriesEnabled,
            verifySubject: verifyPodSubject,
            readBody: limit => readJson(req, limit), admit: admitPodConversation, service: podConversation });
          if (wantsPodSnapshot(req, url)) {
            const result = await podLive.openFeed(req, res, handleGroup, retire =>
              feedCheck ? recheckPodFeed(feedCheck, retire) : reportCheck && recheckPodReport(reportCheck, retire));
            if (result !== true) json(res, result.status, result.data, result.headers);
            return;
          }
          const timing = appEnv === 'staging' && req.method === 'POST' && url.pathname.endsWith('/discussions/open')
            ? await measureLedgerReads(handleGroup) : null;
          const conversation = timing ? timing.result : await handleGroup();
          if (conversation) {
            if (timing && conversation.status === 200) {
              res.setHeader('Server-Timing', `discussions;dur=${timing.totalMs}, storage;dur=${timing.readMs}`);
            }
            json(res, conversation.status, conversation.data, conversation.headers);
            if ([200, 201].includes(conversation.status)) {
              const { podId, id, reply, declined, entry, removed, blocked } = conversation.data.data;
              if (reply || declined === true) friendlyLive.challengeChanged(podId, id, declined === true);
              if (entry?.kind === 'meetup' && (req.method === 'PATCH' || entry.content.status === 'cancelled')
                || removed === true && id?.startsWith('plan_')) friendlyLive.meetupChanged(podId, entry?.id ?? id);
              if (conversation.friendlyScopeChanged || blocked === true) friendlyLive.podChanged(podId);
            }
            if ([200, 201].includes(conversation.status) && conversation.data.data.entry) {
              const { podId, entry } = conversation.data.data;
              podLive.publish({ podId, kind: entry.kind, id: entry.id, ...(entry.parentId ? { parentId: entry.parentId } : {}) });
            } else if (conversation.status === 200 && req.method === 'DELETE' && conversation.data.data.removed === true) {
              const { podId, id, parentId } = conversation.data.data, prefix = id.slice(0, id.indexOf('_'));
              podLive.publish({ podId, id, kind: prefix === 'plan' ? 'meetup' : prefix, ...(parentId ? { parentId } : {}) });
            }
            return;
          }
        }
        if (url.pathname === '/api/community/feed') return json(res, 403, { error: { code: 'COMPETITION_ACCESS', message: 'Sign in to open Community.' } }, { 'cache-control': 'no-store' });
        const response = await competitionRoute({ req, url, readBody: () => readJson(req), account, domain: competitions, tables: competitionTables, tournaments, connectionId, appEnv });
        if (req.method === 'GET' && url.pathname === '/api/competitions/config' && response.status === 200) {
          return json(res, 200, { ...response.data, ...(communitySocial ? { communitySocialEnabled: true, communitySocialPilot: true } : {}), storeReferencesEnabled: Boolean(storeReferences), podConversationEnabled: conversationEnabled, podFeedEnabled: feedEnabled, podChallengesEnabled: challengeEnabled, podFriendlyChallengesEnabled: Boolean(friendlyChallenges), ...(playerToPodChallenges ? { podPlayerToPodChallengesEnabled: true } : {}), ...(playerToPodHandoffEnabled ? { podPlayerToPodHandoffEnabled: true } : {}), ...(podToPodHandoffEnabled ? { podToPodHandoffEnabled: true } : {}), communityUpdatesEnabled, ...(mentionDelivery ? { podMentionsEnabled: true } : {}), podGameStoriesEnabled: gameStoriesEnabled, podReportsEnabled: conversationEnabled && feedEnabled });
        }
        const changedPod = /^\/api\/competitions\/pods\/(pod_[A-Za-z0-9_-]{1,100})(?:\/members)?$/.exec(url.pathname);
        if (changedPod && response.status === 200 && req.method !== 'GET') friendlyLive.podChanged(changedPod[1]);
        return await roomJson(res, response.status, response.data);
      }
      if (req.method === "GET" && url.pathname === "/health") return json(res, 200, {
        ok: true, appearanceRewardsReady: Boolean(earnedSkins.size && accountHistory && accountVerifier), revision,
      });
      if (req.method === "GET" && url.pathname === "/api/account/history") { const accountId = await account(req); return json(res, 200, { history: await accountHistory.summary(accountId) }); }
      if (req.method === 'POST' && url.pathname === '/api/account/missions/exploration-commission/start') {
        const accountId = await account(req), input = await readJson(req);
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'timeZone')) {
          throw Object.assign(new TypeError('Mission start requires one named IANA timezone.'), {status: 400});
        }
        return json(res, 200, {mission: await accountHistory.startExplorationCommission(accountId, input.timeZone)});
      }
      if (req.method === "POST" && url.pathname === "/api/account/achievements/viewed") { const accountId = await account(req); const input = await readJson(req); return json(res, 200, { viewed: await accountHistory.markAchievementRarityViewed(accountId, input?.rarity) }); }
      if (req.method === 'GET' && url.pathname === '/api/account/appearance-catch-up') {
        const accountId = await account(req);
        const notice = await accountHistory.appearanceCatchUp(accountId);
        if (!notice) return json(res, 200, { notice: null });
        const rewardIds = notice.achievementIds.map(id => id === NIGHT_SHIFT_ID ? NIGHT_WATCH_REWARD.id : id);
        const awards = await accountHistory.earnedSkinAwards(accountId, rewardIds);
        const skins = [...earnedSkins.values()]
          .filter(skin => rewardIds.includes(skin.achievement.id) && awards[skin.achievement.id])
          .map(({ id, name, achievement }) => ({ id, name, achievement }));
        return json(res, 200, { notice: skins.length ? { id: notice.id, createdAt: notice.createdAt, skins } : null });
      }
      if (req.method === 'POST' && url.pathname === '/api/account/appearance-catch-up/viewed') {
        const accountId = await account(req), input = await readJson(req);
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'id')) throw Object.assign(new TypeError('Catch-up notice is invalid'), { status: 400 });
        return json(res, 200, { acknowledged: await accountHistory.acknowledgeAppearanceCatchUp(accountId, input.id) });
      }
      if (req.method === "GET" && url.pathname === "/api/account/skin-access") {
        const accountId = await account(req);
        const [access, choices] = await Promise.all([accountHistory.skinAccess(accountId), profileSkinChoices(accountId)]);
        return json(res, 200, { access: { ...access, ...choices } });
      }
      if (req.method === "GET" && url.pathname === "/api/account/preferences") {
        const accountId = await account(req);
        const [preferences, choices] = await Promise.all([accountHistory.preferences(accountId), profileSkinChoices(accountId)]);
        return json(res, 200, { preferences, ...choices });
      }
      if (req.method === "PUT" && url.pathname === "/api/account/preferences") {
        const accountId = await account(req);
        const input = await readJson(req);
        const id = input.personalSkinId;
        if (id) {
          const skin = earnedSkins.get(id), release = await findStudioReward(id);
          if (release) {
            if (!await studioOwned(accountId, release)) throw Object.assign(new Error("Earn the achievements to use this skin."), {status: 403, code: 'SKIN_LOCKED'});
          } else if (skin) {
            const awardId = skin.achievement.id;
            const awards = await accountHistory.earnedSkinAwards(accountId, [awardId]);
            if (!awards[awardId]) throw Object.assign(new Error("Earn the achievement to use this skin."), { status: 403, code: "SKIN_LOCKED" });
          } else if (!await hasPlayerCatalogSkin(id)) {
            throw Object.assign(new Error("Choose a published skin."), { status: 400, code: "INVALID_INPUT" });
          }
        }
        return json(res, 200, { preferences: await accountHistory.savePreferences(accountId, input) });
      }
      if (url.pathname.startsWith('/api/account/meetup-invitation-blocks')) {
        const settings = await meetupInvitationBlocksRoute({ req, url, authority: personalExportAuthority, blocks: invitationBlocks,
          verifySubject: verifyPodSubject, admit: admitMeetupBlocks });
        if (settings) return json(res, settings.status, settings.data, settings.headers);
      }
      if (url.pathname === '/api/account/export/pod-content') {
        const page = await podGroupExportRoute({ req, url, service: podContentExport,
          verifySubject: async request => (await accountIdentity(request)).providerSubject,
          readBody: limit => readJson(req, limit) });
        return json(res, page.status, page.data, page.headers);
      }
      if (url.pathname === '/api/account/export/community-inbox') {
        const page = await communityInboxExportRoute({ req, url, service: communityInboxExport,
          verifySubject: verifyPodSubject, readBody: limit => readJson(req, limit) });
        return json(res, page.status, page.data, page.headers);
      }
      if (req.method === 'GET' && url.pathname === '/api/account/export') {
        const mediaType = 'application/vnd.fivefoldarc.account-export-v2+json';
        const target = req.headers['x-account-target']; // Freeze before provider/account awaits.
        const respond = (status, body, versioned = false) => json(res, status, body,
          { vary: 'Accept', ...(versioned ? { 'content-type': mediaType } : {}) });
        const deny = (status, code, message) => respond(status, { error: { code, message } });
        const unavailable = () => deny(503, 'ACCOUNT_EXPORT_UNAVAILABLE', 'Your data export is unavailable. Try again later.');
        const unsupported = () => deny(406, 'ACCOUNT_EXPORT_CLIENT_UPDATE_REQUIRED', 'This export requires an updated client.');
        const field = (cause, key) => { try { return cause?.[key]; } catch { return undefined; } };
        const sourceUnavailable = () => Object.assign(new Error('Your data export is unavailable.'), { code: 'ACCOUNT_EXPORT_UNAVAILABLE' });
        if (url.search || req.url !== '/api/account/export') return deny(400, 'ACCOUNT_EXPORT_INPUT', 'Invalid account export request.');
        const ready = Boolean(podPrivacyReady && personalExportAuthority && podContentExport && communityInboxExport
          && typeof accountVerifier?.verify === 'function');
        const accountOnly = !podPrivacyRequired && !['podConversationEnabled', 'podFeedEnabled', 'podChallengesEnabled', 'podScopedChallengeAccessEnabled', 'podFriendlyChallengesEnabled'].some(key => options[key] === true)
          && !['competitionStore', 'competitions', 'competitionEraser'].some(key => Object.hasOwn(options, key))
          && Boolean(accountHistory && typeof accountVerifier?.verify === 'function');
        // Supplied but incomplete privacy must not downgrade to account()/ensure.
        if (!ready && !accountOnly) return unavailable();
        let acceptCount = 0;
        for (let index = 0; index < req.rawHeaders.length; index += 2) if (req.rawHeaders[index].toLowerCase() === 'accept') acceptCount++;
        const rawAccept = req.headers.accept;
        const accept = typeof rawAccept === 'string' ? rawAccept.replace(/^[ \t]+|[ \t]+$/g, '').toLowerCase() : null;
        const version2 = acceptCount === 1 && accept === mediaType;
        if (ready && !version2 || acceptCount > 1) return unsupported();
        if (!ready && version2) return unavailable();
        if (!ready && rawAccept !== undefined && !['*/*', 'application/json'].includes(accept)) return unsupported();
        try {
          if (!ready) {
            const accountId = await account(req);
            try { return respond(200, { export: await exportPersonal(accountId) }); }
            catch { throw sourceUnavailable(); }
          }
          let providerSubject;
          try {
            providerSubject = (await accountIdentity(req))?.providerSubject;
            if (typeof providerSubject !== 'string' || !providerSubject.trim()) {
              return deny(401, 'ACCOUNT_EXPORT_AUTH_REQUIRED', 'Sign in to export your data.');
            }
          } catch (cause) {
            return field(cause, 'status') === 401
              ? deny(401, 'ACCOUNT_EXPORT_AUTH_REQUIRED', 'Sign in to export your data.') : unavailable();
          }
          const representation = communityUpdatesOptions(req.headers['x-community-updates-representation']);
          // V4 and later can start without reading inbox storage. The separate
          // inbox pages reject any representation that cannot export their data.
          if (!representation.includeFriendlyChallenges) {
            await communityInboxExport.requireCurrentRepresentation(providerSubject, target, representation);
          }
          const requestPages = req.headers['x-community-report-pages'];
          if (requestPages !== undefined && requestPages !== '1') {
            const match = /^1\/(publicIntroductionReports|nearbyPlayerReports|publicComePlayReports|nearbyPodReports|personalReports)\/(r_[a-f0-9]{64}\.[a-f0-9]{64})$/.exec(requestPages);
            if (!match) return deny(400, 'ACCOUNT_EXPORT_INPUT', 'Invalid account export request.');
            const [, section, cursor] = match;
            const reports = { publicIntroductionReports: new PublicIntroductionReports(accountHistory.store),
              nearbyPlayerReports: new NearbyPlayerReports(accountHistory.store),
              publicComePlayReports: comePlayReportRepository, nearbyPodReports: nearbyPodReportRepository, personalReports: socialData?.reports }[section];
            if (!reports) return unavailable();
            const page = await personalExportAuthority.run(providerSubject, target, { capture: false },
              id => reports.exportPage(id, cursor));
            return respond(200, { targetAccountId: page.accountId, section, ...page.data }, true);
          }
          const reportPages = {};
          const completed = await personalExportAuthority.run(providerSubject, target, { capture: false }, async id => {
            try {
              const personal = await exportPersonal(id, reportPages);
              if (!personal || typeof personal !== 'object' || personal.schemaVersion !== 1) throw sourceUnavailable();
              const blockedMeetupInvitations = await invitationBlocks.list(id);
              if (blockedMeetupInvitations.length) return { ...personal, preferences: { ...personal.preferences, blockedMeetupInvitations } };
              return personal;
            } catch { throw sourceUnavailable(); }
          });
          const more = Object.keys(reportPages).length > 0;
          if (more && requestPages !== '1') return unsupported();
          return respond(200, { exportVersion: 2, targetAccountId: completed.accountId, export: completed.data, ...(more ? { reportPages } : {}),
            sections: { podContent: true, communityInbox: true, communityInboxState: true } }, true);
        } catch (cause) {
          const code = field(cause, 'code');
          if (code === 'ACCOUNT_EXPORT_CLIENT_UPDATE_REQUIRED') return unsupported();
          const statuses = { ACCOUNT_INPUT: 400, ACCOUNT_TARGET_REQUIRED: 409, ACCOUNT_TARGET_CHANGED: 409,
            ACCOUNT_UNAVAILABLE: 503, ACCOUNT_EXPORT_UNAVAILABLE: 503 };
          if (typeof code === 'string' && Object.hasOwn(statuses, code)) {
            const status = statuses[code];
            return deny(status, code, status === 400 ? 'Invalid account export request.'
              : status === 409 ? 'Your account changed. Reopen the export.' : 'Your data export is unavailable. Try again later.');
          }
          return field(cause, 'status') === 401
            ? deny(401, 'ACCOUNT_EXPORT_AUTH_REQUIRED', 'Sign in to export your data.') : unavailable();
        }
      }
      if ((req.method === 'GET' && url.pathname === '/api/account/deletion-context')
        || (req.method === 'DELETE' && url.pathname === '/api/account')) {
        if (registryPrivacyConfigured && !podPrivacyReady) return json(res, 503,
          errorBody('ACCOUNT_DELETION_UNAVAILABLE', 'Account deletion could not be confirmed. Try again.'));
        let subject;
        try {
          const identity = await accountIdentity(req);
          if (typeof identity?.providerSubject !== 'string' || !identity.providerSubject) throw new Error('Missing verified subject');
          subject = identity.providerSubject;
        } catch (error) {
          const unauthenticated = error?.status === 401;
          return json(res, unauthenticated ? 401 : 503, errorBody(
            unauthenticated ? 'ACCOUNT_AUTH_REQUIRED' : 'ACCOUNT_DELETION_UNAVAILABLE',
            unauthenticated ? 'Sign in to manage account deletion.' : 'Account deletion could not be confirmed. Try again.'));
        }
        try {
          const invalid = () => Object.assign(new Error('Invalid deletion input'), { code: 'ACCOUNT_DELETION_INPUT' });
          let intent;
          if (req.method === 'GET') {
            const fields = [...url.searchParams];
            if (fields.length && (fields.length !== 2 || url.searchParams.getAll('deletionId').length !== 1
              || url.searchParams.getAll('targetAccountId').length !== 1)) throw invalid();
            intent = fields.length ? Object.fromEntries(fields) : null;
          } else {
            if (String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') throw invalid();
            try {
              const chunks = []; let size = 0;
              for await (const chunk of req) {
                size += chunk.length; if (size > 32 * 1024) throw invalid();
                chunks.push(chunk);
              }
              // This DTO is exactly two string pairs. Decode each JSON string
              // before checking names, so escaped duplicates cannot be hidden
              // by JSON.parse's last-member-wins object decoding.
              const raw = Buffer.concat(chunks).toString('utf8'), pairs = [];
              const token = /[ \t\r\n]*("(?:\\.|[^"\\])*"|[{}:,])/sy; let position = 0;
              const take = expected => {
                token.lastIndex = position;
                const match = token.exec(raw);
                if (!match || (expected && match[1] !== expected)) throw invalid();
                position = token.lastIndex; return match[1];
              };
              take('{');
              for (let index = 0; index < 2; index++) {
                const name = JSON.parse(take()); take(':');
                pairs.push([name, JSON.parse(take())]);
                if (index === 0) take(',');
              }
              take('}');
              if (!/^[ \t\r\n]*$/.test(raw.slice(position)) || pairs[0][0] === pairs[1][0]
                || pairs.some(([name]) => !['deletionId', 'targetAccountId'].includes(name))) throw invalid();
              intent = Object.fromEntries(pairs);
            } catch { throw invalid(); }
          }
          accountDeletion ??= podPrivacyReady
            ? createAccountDeletionWithCleanup({ accountHistory, competitionEraser, registry, setups, inbox: communityInbox, now: options.now,
              retainedReports: [comePlayReportRepository, nearbyPodReportRepository, ...(socialData?.cleanup ?? [])].filter(Boolean), pushDevices })
            : new AccountDeletion({ accountHistory, competitionEraser, requireCleanupParticipants: podPrivacyRequired });
          if (req.method === 'GET') return json(res, 200, intent
            ? { deletion: await accountDeletion.inspect(subject, intent) }
            : { context: await accountDeletion.context(subject) });
          const receipt = await accountDeletion.delete(subject, intent);
          if (receipt?.status !== 'complete' || receipt.step !== 5 || receipt.deletionId !== intent.deletionId
            || receipt.targetAccountId !== intent.targetAccountId) throw new Error('Unconfirmed deletion receipt');
          return json(res, 204, {});
        } catch (error) {
          // Rebuild this boundary's errors: dependency messages and snapshots
          // must never reach the global handler's status-bearing error response.
          const errors = new Map([
            ['ACCOUNT_DELETION_INPUT', [400, 'Reopen account deletion before continuing.']],
            ['ACCOUNT_DELETION_TARGET_CHANGED', [409, 'Your profile changed. Reopen account deletion.']],
            ['ACCOUNT_DELETION_CONFLICT', [409, 'This deletion request belongs to a different profile.']],
          ]);
          const code = errors.has(error?.code) ? error.code : 'ACCOUNT_DELETION_UNAVAILABLE';
          const [status, message] = errors.get(code) ?? [503, 'Account deletion could not be confirmed. Try again.'];
          return json(res, status, errorBody(code, message));
        }
      }
      if (req.method === "POST" && url.pathname === "/api/account/games") {
        const accountId = await account(req);
        const input = await readJson(req);
        if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !["roomCode", "gameId", "deckId"].includes(key))
          || typeof input.roomCode !== "string" || !/^[A-Z0-9]{6}$/.test(input.roomCode)
          || typeof input.gameId !== "string" || !/^[A-Za-z0-9_-]{16}$/.test(input.gameId)
          || (input.deckId != null && (typeof input.deckId !== "string" || !/^deck_[A-Za-z0-9-]{1,80}$/.test(input.deckId)))) {
          throw Object.assign(new Error("Refresh Fivefold Arc to save a verified game result"), { status: 400, code: "COMPLETION_REQUIRED" });
        }
        await service.ensureRoom(input.roomCode);
        const completion = service.completedSeat(input.roomCode, connectionId, input.gameId);
        const legacySourceGameId = [input.roomCode, completion.completedAt, completion.seatId].join(":");
        const { alreadyOwnedSkinAward, nightWatchAwardId, studioUnlocks = [], ...saved } = await accountHistory.saveCompletedGame(accountId, { ...completion, legacySourceGameId }, input.deckId, appearanceAchievementIds, await studioReleases().catch(() => []));
        const unlockedAchievements = saved.unlockedAchievements.map(achievement => {
          const rewardId = achievement.id === nightWatchAwardId ? NIGHT_WATCH_REWARD.id : achievement.id;
          const unlockedSkinName = achievement.id !== alreadyOwnedSkinAward && skinNamesByAchievement.get(rewardId);
          const names = studioUnlocks.filter(item => item.achievementId === achievement.id).map(item => item.skinName);
          if (unlockedSkinName) names.unshift(unlockedSkinName);
          return names.length ? { ...achievement, unlockedSkinName: names[0], ...(names.length > 1 ? {unlockedSkinNames: names} : {}) } : achievement;
        });
        return json(res, 201, { ...saved, unlockedAchievements });
      }
      const deckResponse = await accountDeckRoute({ req, url, parts, readBody: () => readJson(req), account, accountHistory, deckLists: socialData?.deckLists });
      if (deckResponse) return json(res, deckResponse.status, deckResponse.data);
      if (req.method === "DELETE" && parts[0] === "api" && parts[1] === "account" && parts[2] === "games" && parts[3]) { const accountId = await account(req); await accountHistory.removeGame(accountId, parts[3]); return json(res, 204, {}); }
      if (req.method === "GET" && url.pathname === "/api/developer/access") { feedbackKeyMatches(req.headers["x-feedback-portal-key"]); return json(res, 200, { ok: true }); }
      if (req.method === "POST" && url.pathname === "/api/developer/skins/grant") { feedbackKeyMatches(req.headers["x-feedback-portal-key"]); const input = await readJson(req); const catalog = await appearanceCatalog.read(); if (!publishedGameSkins(catalog, await reservedStudioSkins()).some(skin => skin.id === input.skinId) || !(catalog.skins || []).some(skin => skin.id === input.skinId)) throw Object.assign(new Error("Choose a published skin."), { status: 400, code: "INVALID_INPUT" }); return json(res, 200, { grants: await accountHistory.grantSkin(String(input.accountId || ''), String(input.skinId || ''), input.source === 'payment' ? 'payment' : input.source === 'achievement' ? 'achievement' : 'grant') }); }
      if (req.method === "GET" && url.pathname === "/api/appearance-studio/achievements") {
        feedbackKeyMatches(req.headers["x-feedback-portal-key"]);
        return json(res, 200, {achievements: studioAchievementCatalog});
      }
      if (req.method === "GET" && url.pathname === "/api/appearance-studio/catalog") {
        feedbackKeyMatches(req.headers["x-feedback-portal-key"]);
        const reservedSkins = await reservedStudioSkins();
        const catalog = await appearanceCatalog.read(), available = new Set(publishedGameSkins(catalog, reservedSkins).map(skin => skin.id));
        const audiences = Object.fromEntries((catalog.skins || []).map(skin => {
          if (isInvitationSkin(skin.id)) return [skin.id, 'Invitation'];
          if (isAchievementSkin(skin.id)) return [skin.id, 'Achievement'];
          if (skin.rewardRule && !isRestrictedAppearanceSource(skin, catalog, {rewardRelease: true, reservedSkins})) return [skin.id, 'Achievement draft'];
          if (isRestrictedAppearanceSource(skin, catalog, {reservedSkins})) return [skin.id, 'Restricted source'];
          return [skin.id, skin.status === 'Approved' && available.has(skin.id) ? 'Available to select' : 'Studio draft'];
        }));
        return json(res, 200, { catalog, audiences });
      }
      if ((req.method === "PUT" && url.pathname === "/api/appearance-studio/catalog") || (req.method === "POST" && url.pathname === "/api/appearance-studio/catalog/restore")) {
        feedbackKeyMatches(req.headers["x-feedback-portal-key"]);
        return await withAppearanceMutation(async () => {
        const previous = await appearanceCatalog.read();
        const checked = await checkedCatalogWrite(await readJson(req, 8 * 1024 * 1024), previous, id => appearanceCatalog.readAsset(id));
        for (const asset of checked.uploads) await appearanceCatalog.writeAsset(asset.id, asset, { createOnly: true });
        return json(res, 200, { catalog: await appearanceCatalog.write(checked.catalog, { expectedRevision: previous.revision ?? 0 }) });
        });
      }
      if (req.method === 'POST' && parts.length === 5 && parts[0] === 'api' && parts[1] === 'appearance-studio' && parts[2] === 'skins' && parts[4] === 'publish' && /^[A-Za-z0-9_-]{1,80}$/.test(parts[3])) {
        feedbackKeyMatches(req.headers['x-feedback-portal-key']);
        return await withAppearanceMutation(async () => {
        const catalog = structuredClone(await appearanceCatalog.read());
        const input = await readJson(req);
        checkAppearanceRevision(input?.revision, catalog);
        const skin = catalog.skins.find(item => item.id === parts[3]);
        await checkPublishedDraft(skin, catalog, id => appearanceCatalog.readAsset(id), { restrictedSkins: [...earnedSkins.values(), ...await reservedStudioSkins()] });
        skin.status = 'Approved';
        catalog.revision = (catalog.revision ?? 0) + 1;
        const saved = await appearanceCatalog.write(catalog, { expectedRevision: catalog.revision - 1 });
        return json(res, 200, { catalog: saved, skin: saved.skins.find(item => item.id === parts[3]) });
        });
      }
      if (req.method === "GET" && url.pathname === "/api/game-layout") { const catalog = await appearanceCatalog.read(); return json(res, 200, { layout: catalog.gameDefaultLayout ? publicAppearanceSkin(catalog.gameDefaultLayout) : null }); }
      if (req.method === "GET" && url.pathname === "/api/game-skins") { const skins = await playerCatalogSkins(); return json(res, 200, { skins: skins.map(publicAppearanceSkin).map(({ id, name, edited, interfaceStyle, modeLayouts, background, surface, accent, secondary, text, muted }) => ({ id, name, edited, interfaceStyle, modeLayouts, background, surface, accent, secondary, text, muted })) }); }
      if (req.method === "GET" && parts[0] === "api" && parts[1] === "game-skins" && parts.length === 3 && /^[A-Za-z0-9_-]{1,80}$/.test(parts[2] || "")) {
        const notFound = () => Object.assign(new Error("Published skin not found"), {status: 404, code: "SKIN_NOT_FOUND"});
        const release = await findStudioReward(parts[2]);
        if (release) {
          if (req.headers.authorization && await studioOwned(await account(req), release)) return json(res, 200, {skin: await studioRewardArtwork(release)});
          throw notFound();
        }
        const earnedSkin = earnedSkins.get(parts[2]);
        if (earnedSkin && req.headers.authorization && await requireEarnedSkin(req, earnedSkin)) {
          return json(res, 200, { skin: await materializeEarnedAppearanceSkin(earnedSkin, appearanceCatalog) });
        }
        if (isAchievementSkin(parts[2]) || isInvitationSkin(parts[2])) throw notFound();
        const starter = STARTER_SKINS.find(item => item.id === parts[2]);
        if (starter) return json(res, 200, {skin: await materializeAppearanceSkin(starter, {assets: []})});
        const catalog = await appearanceCatalog.read();
        const storedSkin = (await playerCatalogSkins(catalog)).find(item => item.id === parts[2]);
        if (!storedSkin) throw notFound();
        return json(res, 200, { skin: await materializeAppearanceSkin(storedSkin, catalog, id => appearanceCatalog.readAsset(id)) });
      }
      if (req.method === 'PUT' && url.pathname === '/api/appearance-studio/game-layout') { feedbackKeyMatches(req.headers['x-feedback-portal-key']); throw appearanceInputError('Appearance Studio cannot change the global game default. Save a separate cosmetic draft instead.'); }
      if (req.method === 'POST' && url.pathname === '/api/appearance-studio/phone-layout') {
        feedbackKeyMatches(req.headers['x-feedback-portal-key']);
        const body = await readJson(req, 8 * 1024 * 1024), skin = checkedPreviewSkin(body?.skin);
        const id = randomBytes(12).toString('base64url'), session = { skin, updatedAt: Date.now(), expiresAt: Date.now() + PHONE_LAYOUT_TTL_MS };
        phoneLayoutSessions.set(id, session); return json(res, 201, { id, ...session });
      }
      if (parts[0] === 'api' && parts[1] === 'appearance-studio' && parts[2] === 'phone-layout' && /^[A-Za-z0-9_-]{12,40}$/.test(parts[3] || '')) {
        const session = readPhoneLayoutSession(parts[3]);
        const forwardedScheme = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
        const scheme = ['http', 'https'].includes(forwardedScheme) ? forwardedScheme : req.socket.encrypted ? 'https' : 'http';
        const phoneLayoutUrl = `${scheme}://${req.headers.host}/index.html?appearance-preview=1&phone-layout=${parts[3]}`;
        if (req.method === 'GET' && parts[4] === 'qr') return json(res, 200, { url: phoneLayoutUrl, data: await QRCode.toDataURL(phoneLayoutUrl, { margin: 1, width: 320, errorCorrectionLevel: 'M' }) });
        if (req.method === 'GET') return json(res, 200, session);
        if (req.method === 'PUT') { const body = await readJson(req, 8 * 1024 * 1024); session.skin = checkedPreviewSkin(body?.skin); session.updatedAt = Date.now(); session.expiresAt = Date.now() + PHONE_LAYOUT_TTL_MS; return json(res, 200, session); }
      }
      if (parts[0] === 'api' && parts[1] === 'appearance-studio' && parts[2] === 'assets' && /^[A-Za-z0-9_-]{1,80}$/.test(parts[3] || '')) {
        feedbackKeyMatches(req.headers['x-feedback-portal-key']);
        return await withAppearanceMutation(async () => {
        const id = parts[3], catalog = structuredClone(await appearanceCatalog.read()), row = catalog.assets?.find(item => item.id === id);
        if (req.method === 'POST' && parts[4] === 'approve' && parts.length === 5) {
          const input = await readJson(req); checkAppearanceRevision(input?.revision, catalog);
          if (!row) throw appearanceInputError('Save the pending asset in the catalog before approving it.');
          const storedAsset = row.data ? row : await appearanceCatalog.readAsset(id);
          const asset = checkedAsset(storedAsset, id);
          const wasPending = row.status === 'Pending';
          if (wasPending) { asset.status = 'Approved'; Object.assign(row, assetMetadata(asset)); catalog.revision = (catalog.revision ?? 0) + 1; await appearanceCatalog.writeAsset(id, asset); await appearanceCatalog.write(catalog, { expectedRevision: catalog.revision - 1 }); }
          return json(res, 200, { catalog, asset: wasPending ? asset : storedAsset });
        }
        if (parts.length === 4 && req.method === 'GET') return json(res, 200, { asset: row?.data ? row : await appearanceCatalog.readAsset(id) });
        if (parts.length === 4 && req.method === 'PUT') {
          if (row && (!row.status || row.status === 'Approved')) throw appearanceInputError('Approved artwork is immutable. Import changed artwork under a new asset ID.');
          if (catalog.skins?.some(skin => skin.status === 'Approved' && appearanceAssetReferences(skin).some(reference => reference.id === id))) throw appearanceInputError('Artwork used by an approved skin is immutable. Import a new asset ID.');
          const asset = checkedAsset(await readJson(req, 2 * 1024 * 1024), id);
          if (asset.status !== 'Pending') throw appearanceInputError('New artwork must be Pending until explicitly approved.');
          const existing = await appearanceCatalog.readAsset(id).catch(() => null);
          if (existing && !sameAppearanceAssetContent(existing, asset)) throw appearanceInputError('This asset ID already contains different artwork or metadata. Import it under a new ID.');
          return json(res, 200, { asset: existing || await appearanceCatalog.writeAsset(id, asset, { createOnly: true }) });
        }
        if (parts.length === 4 && req.method === 'DELETE') {
          const input = await readJson(req); checkAppearanceRevision(input?.revision, catalog);
          if (row && (!row.status || row.status === 'Approved')) throw appearanceInputError('Approved artwork cannot be deleted by Studio draft actions.');
          if (catalog.skins?.some(skin => appearanceAssetReferences(skin).some(reference => reference.id === id))) throw appearanceInputError('This artwork is still used by a skin. Clear its draft references first.');
          catalog.assets = (catalog.assets || []).filter(asset => asset.id !== id);
          catalog.revision = (catalog.revision ?? 0) + 1;
          const saved = await appearanceCatalog.write(catalog, { expectedRevision: catalog.revision - 1 });
          // Independent blob stores have no multi-record transaction. Removing
          // metadata first leaves only an unreachable private blob if cleanup fails.
          let cleanupPending = false;
          try { await appearanceCatalog.deleteAsset(id); } catch { cleanupPending = true; }
          return json(res, 200, { catalog: saved, deleted: true, cleanupPending });
        }
        return json(res, 404, errorBody('NOT_FOUND', 'Endpoint not found'));
        });
      }
      if (req.method === "GET" && parts[0] === "dice-skins" && parts[1] && parts[2] && serveDiceSkin(res, parts[1], parts[2])) return;
      if (req.method === "GET" && url.pathname === "/api/feedback") { feedbackKeyMatches(req.headers["x-feedback-portal-key"]); return json(res, 200, { notes: await service.ledger.listFeedback() }); }
      if (req.method === "GET" && url.pathname === "/api/feedback/insights") { feedbackKeyMatches(req.headers["x-feedback-portal-key"]); return json(res, 200, { insights: await service.developerFieldTestInsights() }); }
      if (req.method === "GET" && url.pathname === "/api/feedback/device-activity") {
        feedbackKeyMatches(req.headers["x-feedback-portal-key"]);
        return json(res, 200, { deviceActivity: await service.tableDeviceActivity.summary() });
      }
      if (req.method === "GET" && url.pathname === "/api/feedback/activity") { feedbackKeyMatches(req.headers["x-feedback-portal-key"]); return json(res, 200, { activity: service.developerActivity() }); }
      if (req.method === "GET" && url.pathname === "/api/feedback/diagnostics/recovery") {
        feedbackKeyMatches(req.headers["x-feedback-portal-key"]);
        const roomCode = String(url.searchParams.get("roomCode") || "").trim().toUpperCase();
        if (!/^[A-Z0-9]{6}$/.test(roomCode)) throw Object.assign(new Error("Enter a six-character room code"), { status: 400, code: "INVALID_INPUT" });
        return json(res, 200, { recoverySave: await service.developerRecoverySave(roomCode) });
      }
      if (req.method === "GET" && url.pathname === "/api/feedback/diagnostics") {
        feedbackKeyMatches(req.headers["x-feedback-portal-key"]);
        const query = String(url.searchParams.get("query") || "").trim();
        if (!/^[A-Za-z0-9-]{4,64}$/.test(query)) throw Object.assign(new Error("Enter a room code or game reference"), { status: 400, code: "INVALID_INPUT" });
        return json(res, 200, { matches: await service.ledger.findDiagnostics(query) });
      }
      if (req.method === "GET" && url.pathname === "/api/feedback/diagnostics/recent") {
        feedbackKeyMatches(req.headers["x-feedback-portal-key"]);
        return json(res, 200, { games: await service.ledger.listRecentDiagnostics() });
      }
      if (req.method === "GET" && parts[0] === "api" && parts[1] === "feedback" && parts[2] === "diagnostics" && parts[3]) {
        feedbackKeyMatches(req.headers["x-feedback-portal-key"]);
        const gameId = String(parts[3] || "");
        if (!/^[A-Za-z0-9-]{4,64}$/.test(gameId)) throw Object.assign(new Error("The game reference was invalid"), { status: 400, code: "INVALID_INPUT" });
        const diagnostic = await service.ledger.readDiagnostics(gameId);
        if (!diagnostic) throw Object.assign(new Error("No retained diagnostic record was found for that game"), { status: 404, code: "NOT_FOUND" });
        return json(res, 200, { diagnostic });
      }
      if ((req.method === "PATCH" || req.method === "DELETE") && parts[0] === "api" && parts[1] === "feedback" && parts[2]) {
        feedbackKeyMatches(req.headers["x-feedback-portal-key"]);
        const input = req.method === "DELETE" ? await readJson(req) : await readJson(req);
        const gameId = typeof input.gameId === "string" ? input.gameId : "";
        const status = req.method === "DELETE" ? "deleted" : String(input.status || "open");
        const ownerNote = String(input.ownerNote || "").normalize("NFC").trim().replace(/\s+/gu, " ");
        if (!gameId || !["open", "addressed", "dismissed", "deleted"].includes(status) || Array.from(ownerNote).length > 1000 || /[\p{Cc}\p{Cf}]/u.test(ownerNote)) throw Object.assign(new Error("Feedback review details were invalid"), { status: 400, code: "INVALID_INPUT" });
        const review = { noteId: parts[2], gameId, status, ownerNote, updatedAt: Date.now() };
        await service.ledger.updateFeedback(review);
        return json(res, 200, { review });
      }
      if (req.method === "GET" && url.pathname === "/api/commander-identity") return json(res, 200, await lookupCommanderIdentity(url.searchParams.get("name") || ""));
      if (req.method === "GET" && url.pathname === "/api/cards/lookup") return json(res, 200, await lookupCard(url.searchParams.get("name") || ""));
      if (req.method === "GET" && url.pathname === "/api/cards/interaction") return json(res, 200, await lookupCardInteraction(url.searchParams.get("first") || "", url.searchParams.get("second") || ""));
      if (req.method === "POST" && url.pathname === "/api/connections") return json(res, 201, service.createConnection(await readJson(req)));
      if (req.method === "POST" && url.pathname === "/api/connections/heartbeat") return json(res, 200, service.heartbeat(connectionId));
      if (req.method === "POST" && url.pathname === "/api/rooms") {
        const input = await readJson(req);
        const earnedTableSkinName = await earnedTableSkinNameFor(req, input?.tableSkinId);
        return await roomJson(res, 201, service.createRoom(connectionId, input, { earnedTableSkinName }));
      }
      if (req.method === "POST" && parts[0] === "api" && parts[1] === "recovery" && parts[2]) return await roomJson(res, 200, await service.restoreRoom(parts[2], (await readJson(req)).hostRecoveryKey));
      if (parts[0] === "api" && parts[1] === "rooms" && parts[2]) {
        const code = parts[2].toUpperCase();
        await service.ensureRoom(code);
        if (req.method === "GET" && parts[3] === "join-qr.svg") {
          service.room(code);
          const protocol = String(req.headers["x-forwarded-proto"] || "http").split(",")[0].trim();
          const host = String(req.headers["x-forwarded-host"] || req.headers.host || "localhost").split(",")[0].trim();
          return serveJoinQr(res, code, `${protocol}://${host}`);
        }
        if (req.method === "GET" && parts.length === 3) {
          const room = service.room(code);
          const ownership = service.ownershipStatus(room, connectionId);
          return await roomJson(res, 200, { snapshot: service.snapshot(room), ...(ownership ? { ownership } : {}) });
        }
        if (req.method === "POST" && parts[3] === "claim") {
          const input = await readJson(req);
          return await roomJson(res, 200, competitionTables && req.headers.authorization
            ? await competitionTables.claimRoom(code, connectionId, input, () => account(req))
            : service.claimSeat(code, connectionId, input));
        }
        if (req.method === "POST" && parts[3] === "reclaim") {
          const input = await readJson(req);
          return await roomJson(res, 200, service.claimSeat(code, connectionId, { seatId: input?.seatId, reclaimToken: input?.reclaimToken }, { reclaimOnly: true }));
        }
        if (req.method === "PATCH" && parts[3] === "me") return await roomJson(res, 200, service.mutateOwnSeat(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "adjust") return await adjustRoom(res, code, connectionId, await readJson(req));
        if (req.method === "POST" && parts.length === 4 && parts[3] === "adjust-after") return await adjustAfter(res, code, connectionId, await readJson(req));
        if (req.method === "POST" && parts[3] === "undo-elimination") return await roomJson(res, 200, service.undoElimination(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "resolve-radiation") return await roomJson(res, 200, service.resolveRadiation(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "reset") { const input = await readJson(req); return await roomJson(res, 200, competitionTables ? await competitionTables.reset(code, connectionId, input) : service.resetRoom(code, connectionId, input)); }
        if (req.method === "POST" && parts[3] === "begin-intermission") { const input = await readJson(req); if (competitionTables) await competitionTables.beforeProgress(code, connectionId, 'begin-intermission'); return await roomJson(res, 200, service.beginIntermission(code, connectionId, input)); }
        if (req.method === "POST" && parts[3] === "next-game-ready") return await roomJson(res, 200, service.setNextGameReady(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "next-game-setup") return await roomJson(res, 200, service.setNextGameSetup(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "next-game-skip") return await roomJson(res, 200, service.skipNextGameSeat(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "leave-intermission") return await roomJson(res, 200, service.leaveIntermission(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "next-game-reorder") return await roomJson(res, 200, service.reorderNextGameSeats(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "open-seats") return await roomJson(res, 200, service.openTableSeats(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "coin-toss") return await roomJson(res, 200, service.tossCoin(code, connectionId));
        if (req.method === "GET" && parts[3] === "playtest-notes") return json(res, 200, service.listPlaytestNotes(code, connectionId));
        if (req.method === "POST" && parts[3] === "playtest-notes") return json(res, 201, service.addPlaytestNote(code, connectionId, await readJson(req)));
        if (req.method === "GET" && parts[3] === "playtest-recap") return json(res, 200, service.playtestRecap(code, connectionId));
        if (req.method === "GET" && parts[3] === "match-moment") { const recentAccoladeIds = (url.searchParams.get('recentAccoladeIds') || '').split(',').filter(id => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)).slice(0, RECENT_ACCOLADE_LIMIT); return json(res, 200, service.personalMatchMoment(code, connectionId, recentAccoladeIds, url.searchParams.get("gameId"))); }
        if (req.method === "POST" && parts[3] === "field-test") return json(res, 201, service.recordFieldTest(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "client-diagnostics") return json(res, 201, service.recordClientDiagnostic(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "quick-feedback") return json(res, 201, service.recordQuickFeedback(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "session-kind") return await roomJson(res, 200, service.setSessionKind(code, connectionId, await readJson(req)));
        if (req.method === "GET" && parts[3] === "table-skin" && parts.length === 4) {
          const room = service.room(code);
          service.requireOwner(room, connectionId);
          const release = room.config.earnedTableSkinName && await findStudioReward(room.config.tableSkinId);
          if (release) return json(res, 200, {skin: await studioRewardArtwork(release)});
          const skin = room.config.earnedTableSkinName && earnedSkins.get(room.config.tableSkinId);
          if (!skin) throw Object.assign(new Error("This table has no shared achievement skin."), { status: 404, code: "SKIN_NOT_FOUND" });
          return json(res, 200, { skin: await materializeEarnedAppearanceSkin(skin, appearanceCatalog) });
        }
        if (req.method === "POST" && parts[3] === "table-skin") {
          const input = await readJson(req);
          const room = service.room(code);
          if (service.requireOwner(room, connectionId).seatId !== room.hostSeatId) {
            throw Object.assign(new Error("Only the host may change the table appearance"), { status: 403, code: "HOST_ONLY" });
          }
          const earnedTableSkinName = await earnedTableSkinNameFor(req, input?.tableSkinId);
          return await roomJson(res, 200, service.setTableSkin(code, connectionId, input, { earnedTableSkinName }));
        }
        if (req.method === "GET" && parts[3] === "saved-playtests") return json(res, 200, await service.hostArchive(code, connectionId));
        if (req.method === "POST" && parts[3] === "declare-winner") return await roomJson(res, 200, service.declareWinner(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "declare-tie") return await roomJson(res, 200, service.declareTie(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "eliminate-player") return await roomJson(res, 200, service.eliminatePlayer(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "choose-starting-player") return await roomJson(res, 200, service.chooseStartingPlayer(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "report-starting-player-roll") return await roomJson(res, 200, service.reportStartingPlayerRoll(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "start-game") { const input = await readJson(req); return await roomJson(res, 200, competitionTables ? await competitionTables.start(code, connectionId, input) : service.startGame(code, connectionId, input)); }
        if (req.method === "POST" && parts[3] === "turn-handoff" && parts[4] === "undo") return await roomJson(res, 200, service.undoTurnHandoff(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "turn-tracking") return await roomJson(res, 200, service.setTurnTracking(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "turn-cues") return await roomJson(res, 200, service.setTurnCues(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "turn-pause") return await roomJson(res, 200, service.setTurnPaused(code, connectionId, await readJson(req)));
        if (req.method === "POST" && parts[3] === "turn-handoff") return await roomJson(res, 200, service.handoffTurn(code, connectionId, await readJson(req)));
        if (req.method === "GET" && parts[3] === "events") {
          const target = service.resolveStreamTarget(code, url.searchParams.get("connectionId"), { maxStreamsGlobal });
          const forwarded = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown").split(",")[0].trim();
          if ((sseClients.get(forwarded) || 0) >= maxStreamsPerIp) throw Object.assign(new Error("Too many live update connections from this network. Close an older tab and try again."), { status: 429, code: "SSE_LIMIT" });
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
          });
          const detachService = service.attachStream(target, res);
          sseClients.set(forwarded, (sseClients.get(forwarded) || 0) + 1);
          const detach = () => { detachService(); const remaining = (sseClients.get(forwarded) || 1) - 1; if (remaining > 0) sseClients.set(forwarded, remaining); else sseClients.delete(forwarded); };
          req.on("close", detach);
          return;
        }
      }
      if (req.method === "GET" && url.pathname === "/feedback" && await serveStatic(res, staticDir, "/feedback.html")) return;
      if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
        // Worker-forwarded navigations may have an empty destination, while
        // worker precache requests use CORS mode and keep the deny policy.
        const fetchDestination = req.headers['sec-fetch-dest'];
        const allowNearbyLocation = (localNearbyLocationFixture || useTownLocation) && (req.url === '/' || req.url === '/index.html')
          && req.headers['sec-fetch-mode'] === 'navigate' && (fetchDestination === 'document' || fetchDestination === 'empty');
        if (await serveStatic(res, staticDir, url.pathname, allowNearbyLocation)) return;
      }
      return json(res, 404, errorBody("NOT_FOUND", "Endpoint not found"));
    } catch (error) {
      const status = error.status ?? 500;
      let headers;
      if (!error.status) {
        const requestId = opaque(16);
        const feature = parts?.[0] === "api" ? parts[1] : "static";
        headers = { "x-request-id": requestId };
        console.error(JSON.stringify({
          event: "request_failed",
          at: new Date().toISOString(),
          method: REQUEST_LOG_METHODS.has(req.method) ? req.method : "other",
          feature: REQUEST_LOG_FEATURES.has(feature) ? feature : "other",
          status,
          requestId,
        }));
      }
      return json(res, status, errorBody(error.code ?? "INTERNAL_ERROR", error.status ? error.message : "Internal server error", error.snapshot), headers);
    }
  });
  let deliveryTimer;
  server.once('listening', () => {
    const deliveries = [replyDelivery, invitationDelivery, meetupAnnouncementDelivery, challengeDelivery, mentionRecovery].filter(Boolean);
    if (deliveries.length) {
      const recover = () => Promise.allSettled(deliveries.map(delivery => delivery.sweep()));
      void recover(); deliveryTimer = setInterval(recover, 10000); deliveryTimer.unref();
    }
  });
  if (invitationBlocks) server.once('close', invitationBlocks.onBlock(podLive.retirePair));
  server.once("close", () => { clearInterval(deliveryTimer); service.clearEliminationTimers(); });
  return { server, service, competitions, competitionTables, tournaments, closePrivateChallengeLive: () => friendlyLive.close(),
    ...(communityPush && !webPush ? { communityPushFixture: { deliver: communityPush.deliver } } : {}) };
}
