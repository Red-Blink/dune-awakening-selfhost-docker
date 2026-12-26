import { writeTextAtomic } from "./jsonStore.js";
import { createServer } from "node:http";
import { handleGiveItems, planPlayerItemGrant } from "./giveItemsSet.js";
import { loadRefiningRecipes } from "./refiningRecipes.js";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { createServer as createNetServer, isIPv4 } from "node:net";
import { totalmem } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { filterMapAccess } from "./services/mapAccess.js";
import { spawn } from "node:child_process";
import { existsSync, writeFileSync, chmodSync, mkdirSync, createReadStream, createWriteStream, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isRestartScriptHealthCheck } from "./restartHealthCheck.js";
import { loadConfig, publicConfig, publicConfigForSession, parseAllowedIps, readConsoleBuildId, resolvePorts } from "./config.js";
import { createPrivateNetwork, privateNetworkAllowed } from "./privateNetwork.js";
import { secureTokenOrigin } from "./tailscaleDevice.js";
import { createAuth, csrfTokenMatches, setSessionCookie, clearSessionCookie, json, withSecurityHeaders, parseCookies } from "./auth.js";
import { createRestartTokens } from "./restartToken.js";
import { createDeviceCookies, appendSetCookie } from "./deviceCookie.js";
import { createRefusalAuditGate } from "./refusalAuditGate.js";
import { createLoginRateLimiter, createMutationRateLimiter, resolveClientIp, createApiKeyRateLimiter } from "./rateLimit.js";
import { createApiKeyStore, GLOBAL_RATE_LIMIT_PER_MINUTE } from "./apiKeys.js";
import { createApiKeyDenialRecorder } from "./apiKeyDenials.js";
import { scopeCatalog } from "./apiKeyScopes.js";
import { createBridgeRateLimiter } from "./bridgeRateLimit.js";
import { createInFlightShare } from "./inFlightShare.js";
import { bridgeActionStartsNewGeneration } from "./bridgeReadActions.js";
import { buildSelfUpdateHelperDockerArgs, detectDockerSocketGid, hostedBotSecretEnv, mapWriteFlushTimeoutMs, TaskManager, publicTask } from "./tasks.js";
import { preflight } from "./preflight.js";
import { playerAccessParam } from "./playerAccessParam.js";
import { buildDuneArgs, isDynamicServerService, parseVehicleList, runDockerLogs, runDune, validateLogServiceName, validatePlayerId } from "./runner.js";
// isReadOnlySql comes from db.js, NOT runner.js. runner's copy tests the raw
// string, so a read-only SELECT behind a leading `-- note` or `/* */` header
// does not start with a read keyword and classifies as a WRITE -- a 403 for
// admin on ordinary pasted SQL. db.js strips comments first, substituting a
// space so it cannot fuse tokens or hide a leading `delete`. Sharing one
// classifier with duneDb.runSql also keeps the authorization decision and the
// execution decision from diverging.
import { createDb, hasExecutableStatement, isReadOnlySql, quoteIdentifier } from "./db.js";
import * as duneDb from "./duneDb.js";
import { audit, installAuditShutdownHooks, recordAdminHistory } from "./audit.js";
import { createSecondFactorStore } from "./auth/secondFactorStore.js";
import { secondFactorFailureMessage, secondFactorFailureReason, secondFactorOperatorDetail } from "./auth/secondFactorFailure.js";
import { createFaultThrottle, newReferenceCode, oauthErrorReason, safeLogText, SIGNED_OUT_PAGES, renderSignInErrorPage, rememberReference, recentReferences } from "./auth/signedOutNotice.js";
import { generateTotpSecret, provisioningUri, provisioningQrDataUri, verifyTotpMatch } from "./auth/totp.js";
import { createSessionRevalidator } from "./integrations/discord/sessionRevalidator.js";
import { createPendingStateStore, exchangeDiscordAuthCode, fetchDiscordIdentity, createOAuthTierResolver, buildAuthorizeUrl, oauthStateCookie, clearOAuthStateCookie, OAUTH_STATE_COOKIE, oauthInteractiveCookie, clearOAuthInteractiveCookie, startPromptFor, constantTimeStringEqual, oauthCallbackFailure, setupIdentityExpired } from "./integrations/discord/oauth.js";
import { createHandoff } from "./integrations/discord/handoff.js";
import { roleTiersConfigured, roleTierConflicts, describeRoleTierConflicts, parseRoleIdList } from "./integrations/discord/roleTiers.js";
import { redact, readOutputLines, maskSettingsSecrets } from "./redact.js";
import { itemImagePath, buildingUnlockStatus, buildingUnlockStatusOf, customizationGrantStatus, customizationsListAnswer, isBuildingUnlockItem, isCustomizationGrantItem, itemRequiresDatabaseGrant, listBuildingUnlockItems, listCatalogItems, listCustomizationGrantItems, planCustomizationGrant, resolveCatalogItem, resolveContainerCatalogItem, resolveItemVolume } from "./adminCatalog.js";
import { buildBroadcastCommand, buildShutdownBroadcastCommand, publishCarePackageWhisper, publishServerCommand } from "./rmq.js";
import { clearCarePackageHistory, enableCarePackage, ensureCarePackageServerPersona, grantEligibleCarePackages, grantCarePackage, retryCarePackageGrant, runCarePackageAutoScan, maintainCarePackageHistory, saveCarePackageConfig, carePackageCapabilities, carePackageConfig, carePackageEligiblePlayers, carePackageHistory } from "./carePackage.js";
import { readJsonBody, readMultipartForm, readRawBody, streamRequestToFile } from "./httpSafety.js";
import { buildMapStatusResponse, buildMapsListResponse, buildServerStatusResponse, parseBackupAutoStatus, parseBackupListRows, parseSystemBackupAutoStatus } from "./statusParsers.js";
import { assertInstalledAddonPermission, fetchCommunityAddons, installCommunityAddon, installedAddonContentPath, listInstalledAddons, removeInstalledAddon, setInstalledAddonEnabled, syncInstalledAddonLifecycle, updateCommunityAddon } from "./addons.js";
import { ADDON_TEST_PREVIEW_PATH, createAddonTesting, TEST_ADDON_ACTIONS } from "./services/addonTesting.js";
import { serveAddonTestContent } from "./http/addonTestContent.js";
import { createHardwareStatusProvider, performanceSnapshot as collectPerformanceSnapshot } from "./services/performance.js";
import { serveStatic, contentTypeForPath } from "./http/staticFiles.js";
import { discoverServices } from "./services/serviceDiscovery.js";
import { listSystemBackups, systemArchiveHash, systemBackupBundleMembers, systemBackupDir, validSystemArchiveName, validSystemBackupName } from "./services/systemBackups.js";
import { automaticSystemBackupTotals, removeSystemBackupPassphrase, saveSystemBackupPassphrase, systemAutoBackupEnabled, systemBackupPassphrasePaths, systemBackupInProgress, systemBackupPassphraseProblem, systemBackupPassphraseStatus } from "./services/systemBackupSchedule.js";
import { createRestorePreviewReceipts, restorePreviewRejectionMessage } from "./services/restorePreviewReceipts.js";
import { looksLikeTar, mintSystemBackupName, normalizeImportedSystemMetadata, readEncryptedArchiveHeader, readTarMemberIndex, sanitizeUploadFilename, synthesizeSystemMetadata } from "./services/systemBackupImport.js";
import { createTarHeader, tarArchiveLength, tarPadding, TAR_TRAILER_BYTES, createBackupDownloadArchive, enrichBackupRows, nextImportedBackupName, normalizeImportedBackupMetadata, readCurrentBattlegroupId, validBackupDownloadName } from "./services/backups.js";
import { createMemoryBalancer } from "./services/memoryBalancer.js";
import { createRequestTimingLogger } from "./services/requestTiming.js";
import { collectContainerHealth } from "./services/containerHealth.js";
import { createRealtime, parseObjectFilter, RealtimeError } from "./services/realtime.js";
import { createEncryptedApi, EncryptedApiError } from "./services/encryptedApi.js";
import { createRealtimeAgent, RealtimeAgentError } from "./services/realtimeAgent.js";
import { createConsoleHttps } from "./services/consoleHttps.js";
import { tlsClientAddress } from "./services/tlsClientAddress.js";
import { createConsoleAccess } from "./services/consoleAccess.js";
import { activityAccount, activityCheatFlagsView, activityEconomyView, activitySessionView, activityTransferReceipt, activityTransfersView, canOpenServerActivity, cheatFlagFilters, observeActivitySessions, observeActivityWallets, recordActivityWalletAdjustment, saveWalletAlert, searchPlayers as searchActivityPlayers, validWalletAlert } from "./services/serverActivity.js";
import { readMapIdleState, validMapIdleDelay } from "./services/mapIdleState.js";
import { parseMemorySwapStatus } from "./services/memorySwap.js";
import { createDeathPoller } from "./deathPoller.js";
import { createCombatHistory, combatScope } from "./services/combatHistory.js";
import { createChatHistory } from "./services/chatHistory.js";
import { loadChatContextNames } from "./services/chatContextNames.js";
import { mapChatRegionForServerMap } from "./services/mapChatRegions.js";
import { createCombatAvailability } from "./services/combatAvailability.js";
import { isSafeRedirectUri, unquoteEnv, updateEnvFileValue as updateEnvValue, updateEnvFileValues as updateEnvValues } from "./services/envFile.js";
import { funcomAuthMismatchDetected, matchingFuncomAuthLines, saveFuncomTokenValue as writeFuncomToken, validDockerSince } from "./services/funcomAuth.js";
import { readCharacterTransferSettingsStatus, saveAndApplyCharacterTransferSettings } from "./services/characterTransferSettings.js";
import { analyzeServerTransfer, applyServerTransfer, databasesUnavailable, normalizePlan, normalizeSourceSettings, openSourceDb, probeSource as probeTransferSource, probeTarget as probeTransferTarget, sourceDefaults as transferSourceDefaults } from "./serverTransfer.js";
import { normalizeSshSettings, openSourceTunnel } from "./sourceTunnel.js";
import { handleDiscordAdapterRoute, isDiscordAdapterRoute, readDiscordBotApiToken } from "./integrations/discord/routes.js";
import { fetchOwnedDiscordGuilds, createPendingRegistrationStore, hostedBotOAuthStateCookie, clearHostedBotOAuthStateCookie, hostedBotRegistrationHandleCookie, clearHostedBotRegistrationHandleCookie, hostedBotOAuthReturnPage, HOSTED_BOT_OAUTH_RETURN_SCRIPT } from "./integrations/discord/hostedBotOAuth.js";
import { buildAutoInviteAuthorizeUrl, createAutoInvitePendingStateStore, autoInviteStateCookie, clearAutoInviteStateCookie, autoInviteCompletePage, AUTO_INVITE_COMPLETE_SCRIPT, autoInviteConfirmationIdCookie, clearAutoInviteConfirmationIdCookie, hostedRegisterConfigured, hostedAutoInviteStartConfigured, hostedConfirmationStatusConfigured, HOSTED_SERVICE_NOT_CONFIGURED_REASON, HOSTED_SERVICE_NOT_CONFIGURED_MESSAGE } from "./integrations/discord/autoInvite.js";
import { inlineScriptHeaders } from "./http/inlineScriptPolicy.js";
import { fetchJsonWithTimeoutAndRetry } from "./services/httpWithRetry.js";
import { handleI18nRoute, isPublicOrMeshI18nRoute } from "./services/i18nService.js";
import { discordAdapterEnabled } from "./integrations/discord/adapter.js";
import { initializeDiscordAdapterSchema } from "./integrations/discord/schema.js";
import { actionForRoute, earlierActionForRoute, ROUTE_ACTIONS, NAMESPACES } from "./actions.js";
import { playerMayCall, guildRosterForSession, playerOwnedAssetsBody, effectiveAccess, ownedViewForSession, statusBodyForSession, isOwnCharacterId, playerVehicleLimits } from "./playerScope.js";
import { BACKEND_ERROR, PUBLIC_ERROR, errorTextForViewer, isBackendError, publicMark } from "./errorDisclosure.js";
import { backupListForSession, bodyForHostView, jsonTextForViewer, setHostRoots, sseFrameForViewer, textForViewer } from "./hostDataView.js";
import { AppearanceError, appearanceCacheMs, createAppearanceGate, createBaseAppearanceReader, isDatabaseUnavailable, isStatementTimeout, parseEntityId, playerAppearance, vehicleAppearance } from "./appearance.js";
import { evaluate, OWNER_BACKUP_ACTIONS, loadPolicies, getAllPolicies, setPolicies, allKnownActions, resolveAllowedActions, resolveSessionTier, POLICY_STORE_UNREADABLE } from "./policy.js";
import { assertBridgeCaller } from "./addonBridgeAccess.js";
import { customizationGrantOutcome, liveItemGrantOk, liveItemGrantPublished, liveItemGrantWarning, summarizeCustomizationGrantResults } from "./grantResults.js";
import { primeMessageOfTheDayOnlineState, readMessageOfTheDay, recordMessageOfTheDayScanFailure, restoreMessageOfTheDay, runMessageOfTheDayScan, saveMessageOfTheDay } from "./services/messageOfTheDay.js";
import { primePlayerAnnouncementOnlineState, readPlayerAnnouncements, restorePlayerAnnouncements, runPlayerAnnouncementScan, savePlayerAnnouncements } from "./services/playerAnnouncements.js";
import * as restartQueue from "./services/restartQueue.js";
import { persistSpicefieldOverride } from "./services/spicefieldOverrides.js";
import { liveMapSpice } from "./services/liveMapSpice.js";
import { resolveCoriolisCycle } from "./services/coriolisSeed.js";
import { liveMapPoi } from "./services/liveMapPoi.js";
import { deliverMapChatToRecipients } from "./services/mapChatDelivery.js";
import { applySavedLandsraadMilestonePreset, createLandsraadMilestoneReconciler, readLandsraadMilestonePreset, saveLandsraadMilestonePreset } from "./services/landsraadMilestones.js";
import { exportBlueprint, importBlueprint, listBlueprints, deleteBlueprint } from "./blueprints.js";
import { BaseBackupError, baseBackupHttpError, checkBaseBackupDeletable, deleteBaseBackup, exportBaseBackup, exportLiveBase, importBaseBackup, listBaseBackups, updateBaseBackup } from "./baseBackups.js";
import { loadJourneyTagsData } from "./services/journeyTags.js";
import { journeyCatalogUnverifiedBuild } from "./duneDb/journeyProgress.js";
import { readSteamBuildId } from "./services/steamBuild.js";
import { getCommunityBlueprint, getCommunityBlueprintPreview, listCommunityBlueprints } from "./services/blueprintCatalog.js";
import { createZipArchive } from "./services/zipArchive.js";
import { resolveMapCombatState } from "./services/mapCombatState.js";
import { addonGrantCapacityCheck, grantAddonItem } from "./addonItemGrants.js";
import { deleteAddonData, listAddonData, readAddonData, writeAddonData } from "./addonDataStore.js";
import { createAddonDeliveryService, deferAddonDelivery } from "./addonDeliveries.js";
import { EDA_EXCHANGE_BOT_ADDON_ID, ADDON_SCHEDULER_PERMISSION, createAddonJobScheduler, probeBuybackEligibility, refreshBuybackLog, readBuybackLog, clearBuybackLog, readBuybackSchedule, saveBuybackSchedule, readSeedSchedule, saveSeedSchedule, createListedMarketUnitPrice, createListedPriceFactor } from "./addonJobs.js";
import { createCommunityStats } from "./services/communityStats.js";
import { createPublicDirectoryReporter, normalizeDiscordInvite, readDirectorySettings, readGameBuild } from "./services/publicDirectory.js";
import { choamTerminalOverview, installChoamTerminals, removeChoamTerminals, setChoamTerminalPosition, clearChoamTerminalPosition, derivePlacementFromPlayer, evaluateCaptureFreshness } from "./services/choamTerminals.js";
import { clearExchangeCache, exchangePlayerPrices, exchangeStats, listExchangeBoard, listExchangeItems, listExchangeListings, readExchangeConfig, saveExchangeConfig } from "./services/exchange.js";
import { ensureExchangeHistory, exchangeTransactionOverview, listExchangeTransactions } from "./services/exchangeHistory.js";
import { marketItemsRevision } from "./services/marketSeedPlans.js";
import { listMarketExchanges, marketBotStatus, saveMarketBuybackSchedule, saveMarketSeedSchedule, decodeSeedPlanCsvUpload, exportMarketSeedPlanCsv, importMarketSeedPlanFromCsv, renameMarketSeedPlan, saveMarketSeedPlanAs, setActiveMarketSeedPlan } from "./services/exchangeMarket.js";
import { saveMarketBotSettings } from "./services/marketBotSettings.js";
import { loadMarketSeedPlan } from "./addonSeedJob.js";
import { readMarketItemOverrides, saveMarketItemOverrides, readUnsafeTemplateIds, readVendorOnlyTemplateIds, readContentByTemplate, marketContentPackStatus, listBotItemCatalogPickerItems, getOverrideRow, isRowEnabled, newItemKey, mergeMarketSeedPlanWithOverrides, readExcludedTemplateIds } from "./services/marketItemOverrides.js";
import { autoRefillPublicState, clampAutoRefillNextRun, createAutoRefillScheduler, setBaseAutoRefill } from "./services/autoRefill.js";
import { autoRefillWaterPublicState, clampAutoRefillWaterNextRun, createAutoRefillWaterScheduler, readAutoRefillWaterState, setBaseAutoRefillWater, setCargoAutoRefillWater } from "./services/autoRefillWater.js";
import { autoRefillSettingsView, saveAutoRefillSettings } from "./services/autoRefillSettings.js";
import { calculateAlwaysOnHostMemorySafety } from "./services/hostMemorySafety.js";
import { parseEffectiveGuildMemberLimit } from "./services/guildSettings.js";
import { parseEffectivePermissionLimit } from "./services/permissionSettings.js";
import { createSharedDeleteBackup, flushBaseRefillQueues } from "./services/baseRefillFlush.js";
import { verifyBaseBackupState } from "./services/baseBackupSafety.js";
import { createSingleFlight } from "./services/singleFlight.js";
import { createReadCommandCache } from "./services/readCommandCache.js";
import { createStatusReads } from "./services/statusReads.js";
import { banPlayer, bannedFlsIds, createPlayerBanEnforcer, playerBanFor, unbanPlayer } from "./services/playerBans.js";
import { findPlayerForLiveAction, playerIsOnlineForLiveAction } from "./playerLiveActions.js";
import { retireLegacyEdaExchangeBot } from "./services/marketBotRetirement.js";
import { readSelfUpdateStatus } from "./services/selfUpdateStatus.js";
import { createWebhookNotifier } from "./services/webhookNotifier.js";
import { createScheduledMapMessageScheduler } from "./services/scheduledMapMessages.js";
import { createPlayerLoginMessages } from "./services/playerLoginMessages.js";
import { createDockerCleanupSchedule } from "./services/dockerCleanupSchedule.js";
import { createQaUpdates } from "./services/qaUpdates.js";
import { SETUP_CONFIG_KEYS, validHostDatacenterId } from "./services/setupConfig.js";
import { clearRestartHistory, readRestartHistory } from "./services/restartHistory.js";
import { playerListSettingsView, resolvePlayerInactiveWeeks, savePlayerListSettings } from "./services/playerListSettings.js";
import { resolveAutoStartBattlegroup, saveServerStartupSettings, serverStartupSettingsView } from "./services/serverStartupSettings.js";
import { validateDiscordRoleIds, readDiscordBotSettingsState, applyDiscordBotEnableRequest, discordAdminRoleIdsChanged, updateDiscordBotRoleIds, persistHostedBotConnectedGuild, setDeploymentChoice, revertHostedBotSetup, markHostedBotTokenShared, confirmHostedBotConnection, revokeUnconfirmedHostedBotToken, reloadDiscordBotSettings, mintHostedControlKey, endHostedInvites, followHostedControlKey, hostedInviteHeard, hostedInviteGone, hostedAdapterClosed, dropHostedControlKey } from "./integrations/discord/adapterSettings.js";
import { controlKeyRef, pendingInvites, pendingTokenHash } from "./integrations/discord/hostedControlKey.js";
import { createHostedControlClient, hostedControlConfigured } from "./integrations/discord/hostedControlClient.js";
import { createHostedRoleSync, hostedRolesAreSet } from "./integrations/discord/hostedRoleSync.js";
import { readHostedConnection, tokenHash } from "./integrations/discord/hostedConnection.js";
import { createHostedUnregister, INVITE_POLL_MS, inviteOutcome } from "./integrations/discord/hostedUnregister.js";
import { HOSTED_BOT_CLIENT_SECRET_KEY, hostedBotClientSecretMigrated, readEnvFileSettings, savedDiscordSettingsUnreadable } from "./integrations/discord/managedEnv.js";

const config = loadConfig();
setHostRoots([config.repoRoot, config.generatedDir, config.secretsDir, config.staticDir, config.duneScript, config.spiceLocationsFile]);
const consoleInstanceId = randomUUID();
const privateNetwork = createPrivateNetwork(config, serverLocalIps);
const consoleAccess = createConsoleAccess({
  repoRoot: config.repoRoot,
  configured: process.env.DUNE_CONFIGURED_ADMIN_ALLOWED_IPS,
  legacy: process.env.ADMIN_ALLOWED_IPS
});
config.allowedIps = consoleAccess.activeIps();
Object.defineProperty(config, "consoleAccessReviewRequired", { get: () => consoleAccess.status().pending });
if (config.consoleAccessReviewRequired) console.warn("Console IP restrictions await confirmation in Settings; existing access is preserved.");
const hardwareStatus = createHardwareStatusProvider({ filesystemPath: config.repoRoot });
const readCommandCache = createReadCommandCache();
// Status commands walk Docker, PostgreSQL, RabbitMQ, and logs. Keep a fresh
// snapshot briefly, then serve that bounded snapshot while one shared refresh
// runs in the background. This avoids repeating several seconds of identical
// host work for every integration poll. ADMIN_STATUS_CACHE_MS=0 turns it off.
const statusCommandCache = createReadCommandCache({ ttlMs: config.statusCacheMs, staleMs: config.statusCacheMs > 0 ? 30000 : 0 });
const statusReads = createStatusReads({
  statusCache: statusCommandCache,
  readinessCache: readCommandCache,
  argsFor: (operation) => buildDuneArgs(operation, {}),
  runArgs: (args) => runDune(config, args)
});
const CONSOLE_PROCESS_STARTED_AT = Date.now();
let edaRetirement = { retired: false, addonRemoved: false, migrated: false, changed: false, backupDir: "", cleanupError: "" };
try {
  edaRetirement = await retireLegacyEdaExchangeBot(config);
  if (edaRetirement.changed) {
    console.log(`EDA Exchange Bot retirement complete; Market Bot is managed under Exchange.${edaRetirement.backupDir ? ` Backup: ${edaRetirement.backupDir}` : ""}`);
  }
  if (edaRetirement.cleanupError) {
    console.warn(`EDA Exchange Bot cleanup will be retried at next startup: ${redact(edaRetirement.cleanupError)}`);
  }
} catch (error) {
  // A bad legacy schedule must not be silently discarded. Keep the old addon
  // bridge available for this process and retry the migration next startup.
  console.warn(`EDA Exchange Bot retirement deferred: ${redact(error?.message || "Unexpected error.")}`);
}
const policyLoad = loadPolicies(config.repoRoot);
if (policyLoad.invalid) {
  console.warn(policyLoad.unreadable
    ? `IAM policy file at ${policyLoad.path} could not be read; the built-in owner policy is in force, every other tier has no permissions, and saving is blocked until the file can be read.`
    : `IAM policy file at ${policyLoad.path} is not a valid policy store; only its readable parts are in force.`);
}
for (const tier of policyLoad.migratedTiers || []) {
  // Every OTHER tier's stored policy loaded and applied as-authored -- see
  // migrateObsoleteTiers() in policy.js for why this is a notice, not a
  // warning that access changed for anything but the removed tier itself.
  console.warn(`IAM policy notice: removed the obsolete "${tier}" tier document from ${policyLoad.path} (folded into "player" previously; this document was never dropped from the file). Every other tier's stored policy was preserved unchanged.`);
}
for (const { tier, pattern, successors } of policyLoad.deprecatedActions || []) {
  // Still enforced with its original meaning (see REMOVED_ACTION_ALIASES), so
  // this is a migration notice, not a warning that access changed.
  console.warn(`IAM policy notice: ${tier} names "${pattern}", which was split into ${successors.join(", ")}. It still applies as before; name the successors to silence this.`);
}
for (const { tier, pattern } of policyLoad.unknownActions) {
  // Loaded anyway (see loadPolicies), but an operator who hand-edited a Deny
  // into the file needs to know it matches no real action and is withholding
  // nothing. Silence here is how a policy comes to look safer than it is.
  console.warn(`IAM policy warning: ${tier} names "${pattern}", which matches no known action and has no effect.`);
}
// A secret supplied as a plain env var is visible to any process on the host
// that can read `ps`/`/proc/<pid>/environ`, which a file under
// runtime/secrets/ (mode 0600, `_FILE` convention) is not. Warn once at
// startup so an operator choosing between the two ways to supply a secret
// knows the env-var path leaves it more exposed. Both are supported on
// purpose, so this never refuses to start.
if (config.discordOAuthClientSecretEnvManaged) {
  console.warn("Security notice: DISCORD_OAUTH_CLIENT_SECRET is set as a plain environment variable, visible to any process on this host that can read this process's environment (ps, /proc/<pid>/environ). Prefer runtime/secrets/discord-oauth-client-secret.txt instead.");
}
if (config.discordBotHandoffSecretEnvManaged) {
  console.warn("Security notice: DISCORD_BOT_HANDOFF_SECRET is set as a plain environment variable, visible to any process on this host that can read this process's environment (ps, /proc/<pid>/environ). Prefer runtime/secrets/discord-bot-handoff-secret.txt instead.");
}
// Discord setup took effect on this boot: drop the "restart pending" marker.
if (config.discordOAuthConfigured) {
  try { const m = resolve(config.generatedDir, "discord-setup-pending-restart"); if (existsSync(m)) unlinkSync(m); } catch { /* ignore */ }
}
const auth = createAuth(config);
// One second-factor store instance for the process (the store enforces this;
// constructing a second one for the same file would defeat serialization).
// A recovery stays pending as long as the re-setup session it hands out lives.
const secondFactor = createSecondFactorStore({ filePath: config.secondFactorFile, recoveryWindowMs: config.enrollmentSessionTtlMs });
const nowSeconds = () => Math.floor(Date.now() / 1000);
function waitPhrase(seconds) {
  const [count, unit] = seconds < 60 ? [seconds, "second"] : [Math.ceil(seconds / 60), "minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}
function midRecoveryMessage(retryAfterSeconds) {
  return `This console is mid-recovery. Finish the two-factor reset, or restart it by signing in with your password and the same recovery code. Otherwise your previous authenticator works again in ${waitPhrase(retryAfterSeconds)}.`;
}
function codeLimitMessage(retryAfterSeconds) {
  return `Too many incorrect authenticator codes. Wait ${waitPhrase(retryAfterSeconds)}, then try again.`;
}
// Restricted second-factor setup scopes (RFC §4 enrollment, §2.3 recovery
// re-setup). They differ only in how /2fa/confirm persists (enroll = if-absent,
// resetup = overwrite an existing factor whose device was lost).
const SETUP_SCOPES = new Set(["enroll", "resetup"]);
// Routes a restricted setup-scope session may reach (allowlist guard below).
//
// DO NOT add a route here just because it is under /api/auth/2fa/. Not
// every 2fa route is an enrollment route: /2fa/recovery-codes/regenerate is
// deliberately absent, because a re-setup session must not be able to mint a
// fresh code set and stop there without completing re-enrollment. Adding an
// entry here EXEMPTS that path from the setup-scope 403 below -- it never
// tightens anything.
const ENROLL_ALLOWED = new Set([
  "/api/auth/2fa/setup",
  "/api/auth/2fa/confirm",
  "/api/auth/2fa/cancel",
  "/api/auth/logout",
  "/api/auth/me",
]);

// Fail-closed responder for a second-factor store error on the login path.
// Distinguishes a NEWER-version file (deploy rollback: the state is GOOD -- the
// operator must upgrade, NOT delete) from genuine corruption, so the 503 text
// can never instruct an operator to destroy valid 2FA state (store 's
// SecondFactorVersionError exists precisely for this).
export { secondFactorFailureReason };

// `action` is parameterised: this was hardcoded to "auth.login", which
// is why both credential routes hand-rolled their own copy of the ternary AND
// dropped the version-specific guidance below -- sending an operator whose
// state is GOOD off to "the sign-in page's error" to find the do-not-delete
// warning.
function secondFactorUnavailable(res, loginUrl, req, err, action = "auth.login", detail = {}) {
  // The response says what happened in one plain sentence plus a reference code;
  // the file path and the steps go to the audit and the console log under it (#1785).
  // The same fault fails every attempt, so only the first one in a minute writes the audit row, the
  // console line and the Settings entry; the rest show the same code and write nothing. The next row
  // says how many attempts it stands for.
  const reason = secondFactorFailureReason(err);
  const visit = signedOutFaultThrottle.visit(`second_factor:${action}:${reason}`);
  let reference = visit.ref;
  if (visit.logged) {
    reference = newReferenceCode();
    visit.commit(reference);
    const operator = secondFactorOperatorDetail(err);
    audit(config, loginUrl, action, { ok: false, ...detail, reason, ref: reference, operator, ...(visit.suppressed ? { suppressed: visit.suppressed } : {}) });
    console.warn(`[sign-in ${reference}] ${operator}`);
    rememberReference({ ref: reference, kind: "second_factor", reason });
  }
  return json(res, 503, { error: `${secondFactorFailureMessage(err)} Reference: ${reference}`, reference });
}
// Fresh proof of the Tier 3 credential from an ALREADY AUTHENTICATED session.
//
// This preamble -- limiter key, throttle check, password compare, second-factor
// probe, TOTP verify, metered failure on every refusal and recordSuccess
// exactly once -- was written three times: the login route (its origin),
// adminPasswordRoute, and recoveryCodesRegenerateRoute. Each copy
// independently repeated the metering discipline, so a future fix to it had to
// land in three places or one route would silently stop throttling. The
// operator-facing strings travelled with it and could drift apart on a surface
// where the same person hits both controls from one page.
//
// `requireEnrolled` is the one genuine difference between the two callers and
// is therefore a parameter rather than something smoothed over: password
// rotation skips TOTP entirely when no factor exists (there is nothing to
// prove yet), while recovery-code regeneration has nothing to regenerate and
// must refuse.
//
// Returns { ok: true } when the caller may proceed. On refusal it has ALREADY
// audited and responded -- the caller must return immediately.
async function requireFreshTier3Proof(req, res, body, { auditUrl, action, actor = {}, requireEnrolled }) {
  const deny = (status, payload, reason, headers) => {
    audit(config, auditUrl, action, { ok: false, ...actor, reason });
    json(res, status, payload, headers || {});
    return { ok: false };
  };
  // Every requireFreshTier3Proof caller (password rotation, recovery-code
  // regeneration, TOTP enable/disable, Discord OAuth disable and forget) shares
  // ONE bucket per IP, deliberately and not keyed by action (see
  // `discordOAuthDisable.integration.test.js`, "disable shares its rate-limit
  // bucket with password rotation -- exhausting one blocks the other"). They
  // all require a valid session AND CSRF token (the same threat model: a
  // compromised or stolen session grinding credentials), and splitting them
  // apart would let an attacker who trips the bucket on one authenticated
  // action simply move to another with a fresh budget.
  const rateKey = loginRateLimitKey(req);
  const rate = credentialProofRateLimiter.check(rateKey);
  if (!rate.allowed) {
    return deny(429, { error: "Too many attempts. Please wait a few minutes, then try again." }, "rate_limited", { "retry-after": String(rate.retryAfterSeconds) });
  }
  if (!(await auth.passwordMatches(body.currentPassword))) {
    credentialProofRateLimiter.recordFailure(rateKey);
    return deny(400, { error: "Current password is incorrect." }, "bad_password");
  }
  if (!config.consoleTotpEnabled) {
    credentialProofRateLimiter.recordSuccess(rateKey);
    return { ok: true, rateKey };
  }
  let configured;
  try {
    configured = await secondFactor.isConfigured();
  } catch (err) {
    credentialProofRateLimiter.recordFailure(rateKey);
    secondFactorUnavailable(res, auditUrl, req, err, action, actor);
    return { ok: false };
  }
  if (!configured) {
    // Metered like its siblings: this branch sits downstream of a VERIFIED
    // password, so leaving it unmetered and unlogged made it a silent oracle.
    credentialProofRateLimiter.recordSuccess(rateKey);
    if (!requireEnrolled) return { ok: true, rateKey };
    return deny(400, { error: "No second factor is set up on this console yet, so there are no recovery codes to regenerate." }, "not_configured");
  }
  const totpCode = String(body.totpCode ?? "").trim();
  if (!totpCode) {
    credentialProofRateLimiter.recordFailure(rateKey);
    return deny(400, { totpRequired: true, error: "Enter your current authenticator code to continue." }, "totp_missing");
  }
  let verify;
  try {
    verify = await secondFactor.verifyTotpToken(totpCode, nowSeconds());
  } catch (err) {
    credentialProofRateLimiter.recordFailure(rateKey);
    secondFactorUnavailable(res, auditUrl, req, err, action, actor);
    return { ok: false };
  }
  if (!verify.ok) {
    credentialProofRateLimiter.recordFailure(rateKey);
    // #578 review finding: a "recovery_pending" result (the old
    // authenticator is dead, a recovery is already in progress against this
    // factor -- see the login route's own identical branch) fell through to
    // the generic clock-skew message below, sending the operator down a
    // futile troubleshooting path instead of toward the actual situation
    // (finish or restart the resetup, or wait for it to expire).
    if (verify.reason === "recovery_pending") {
      return deny(400, { totpRequired: true, error: midRecoveryMessage(verify.retryAfterSeconds) }, "totp_recovery_pending");
    }
    if (verify.reason === "locked") {
      return deny(429, { totpRequired: true, error: codeLimitMessage(verify.retryAfterSeconds) }, "totp_locked", { "retry-after": String(verify.retryAfterSeconds) });
    }
    // A replay is the code you just signed in with -- the default first attempt
    // from the settings form. "Check your clock" sent operators hunting a
    // problem they did not have.
    const replay = verify.reason === "replay";
    return deny(400, {
      totpRequired: true,
      error: replay
        ? "That code was already used. Wait for your authenticator to show the next one, then try again."
        : "That authenticator code was not accepted. Check your device's clock and enter the current code.",
    }, `totp_${verify.reason || "invalid"}`);
  }
  credentialProofRateLimiter.recordSuccess(rateKey);
  return { ok: true, rateKey };
}
const qaUpdates = createQaUpdates(config, { auth });
const loginRateLimiter = createLoginRateLimiter();
// Password sign-in from a browser that has signed in before (a valid known-browser
// cookie, deviceCookie.js) or that already holds a password session is counted here,
// per browser, with no shared address bucket: failures from other people behind the
// same address (a plain port forward) cannot lock it out. Anyone without such a
// cookie stays in loginRateLimiter above, so online guessing is bounded exactly as
// before: 8 failures per address and 32 in total per 15 minutes, 8 per cookie here.
const knownBrowserLoginLimiter = createLoginRateLimiter({ globalMaxAttempts: Infinity });
const deviceCookies = createDeviceCookies(config.sessionSecret, { generation: () => auth.securityGeneration() });
// A SEPARATE bucket for the Discord OAuth callback/start: it is reached by
// unauthenticated third parties (junk state, not-a-member), and must never be
// able to spend the password-login limiter's shared __global__ budget and lock
// operators out of the password fallback. Same limits, independent bucket.
// No shared __global__ bucket here (globalMaxAttempts: Infinity). That bucket
// exists to slow a DISTRIBUTED password brute-force; the OAuth callback has no
// guessable secret (a 128-bit random state that must also match a cookie), so
// the only thing a global bucket would achieve is letting any anonymous party
// -- or a public community's own non-member players hitting "not authorized"
// -- lock every user out of Discord sign-in for 15 minutes at a time. The
// per-client bucket stays, which is the real protection.
const oauthCallbackRateLimiter = createLoginRateLimiter({ globalMaxAttempts: Infinity });
// GET /api/auth/discord/start is unauthenticated and creates server-side
// state, so it is metered per client on its own (the login limiter only ever
// counts FAILURES, which /start never records). Generous for a human, tight
// for a loop that tries to flood the pending-state table.
const OAUTH_START_PER_MINUTE = 20;
const oauthStartRateLimiter = createMutationRateLimiter({ maxRequests: OAUTH_START_PER_MINUTE, globalMaxRequests: Infinity, windowMs: 60 * 1000 });
// Each /api/health?build= answer hashes index.html and the route is unauthenticated, so one address gets this many
// comparisons a minute (the restart script asks about once every two seconds for under two minutes). The build id is the
// hash of the public index.html, so a match answer reveals nothing a visitor cannot compute; this only bounds the work.
const HEALTH_BUILD_CHECKS_PER_MINUTE = 120;
const healthBuildLimiter = createMutationRateLimiter({ maxRequests: HEALTH_BUILD_CHECKS_PER_MINUTE, globalMaxRequests: Infinity, windowMs: 60 * 1000 });
// Behind a local proxy the Console was not told about, every anonymous request carries the proxy's address, so a flood
// shares the one bucket above with the restart script and could make its post-rebuild check fail falsely. The script
// sends x-dune-restart-check from the host: a request with that header, from a strict loopback peer, and with none of
// the headers a proxy adds, has a bucket of its own (same bound; see restartHealthCheck.js).
const healthRestartCheckLimiter = createMutationRateLimiter({ maxRequests: HEALTH_BUILD_CHECKS_PER_MINUTE, globalMaxRequests: Infinity, windowMs: 60 * 1000 });
// Separate bucket for re-proving the Tier 3 credential from an ALREADY
// AUTHENTICATED session: every requireFreshTier3Proof caller (password
// rotation, recovery-code regeneration, TOTP enable/disable, Discord OAuth
// disable and forget), plus the 2FA enrollment confirm step, which keys its
// own per-session bucket here.
//
// These used to share the login limiter, which was documented as deliberate but
// is a real denial-of-service path: the sharing let anyone holding a
// stolen session cookie exhaust the login bucket -- and, at 32 failures, the
// process-wide `__global__` bucket (recordSuccess relieves it by one unit, but
// not once it has tripped, so a tripped bucket serves its full block) --
// locking every operator out of /api/auth/login, the only route back in. It
// also newly exposed ADMIN_PASSWORD-managed installs, where adminPasswordRoute
// short-circuits before the limiter and no authenticated route could
// previously burn login budget at all.
//
// Same per-key thresholds, independent accounting. The trade-off, stated
// plainly: an attacker now gets a separate allowance here instead of one shared
// pool. That is the right side to err on, because these routes are reachable
// only WITH a valid session and CSRF token, while /api/auth/login is reachable
// by anyone -- two very different exposures should not share one lockout.
//
// There is deliberately no process-wide failure bucket here: a few addresses
// posting bad passwords could otherwise trip it and block every fresh-proof
// action for everyone, including password rotation. The per-address limit is
// the only cap on this limiter.
const credentialProofRateLimiter = createLoginRateLimiter({ globalMaxAttempts: Infinity });
const oauthPendingStates = createPendingStateStore();
const hostedBotPendingRegistrations = createPendingRegistrationStore({ sweepIntervalMs: 60_000 });
// A second, independent createPendingStateStore() instance with the same shape
// console-login's own `oauthPendingStates` uses (state + PKCE
// verifier/challenge, TTL, capacity cap, single-use consume), scoped to this
// flow's own state cookie/path so the two OAuth purposes never share a
// pending-state pool.
const hostedBotOAuthPendingStates = createPendingStateStore();
// A third, independent pending-state store for the auto-invite flow,
// deliberately not shared with hostedBotOAuthPendingStates above (that one
// backs the "Connect to hosted bot" registration flow). See autoInvite.js's
// header comment for why this store does not reuse createPendingStateStore()'s
// PKCE-shaped API.
const hostedBotAutoInvitePendingStates = createAutoInvitePendingStateStore();
let hostedBotAutoInviteStartInFlight = false;
// Confirmation statuses that end a connection attempt without a connection.
const HOSTED_BOT_ENDED_UNCONFIRMED = new Set(["denied", "owner_changed", "timed_out", "failed", "expired"]);
const HOSTED_BOT_TOKEN_REPLACED_MESSAGE = "The bot token that was shared with the service has been replaced. To use your own bot, select Self Hosted, then select Regenerate Token to get a new one for it.";
// When the hosted setup had been all that enabled the adapter, it is switched
// off again, so there is no token to regenerate.
const HOSTED_BOT_SETUP_RESET_MESSAGE = "The bot token that was shared with the service has been replaced and the setup was reset. Start the connection again from step 1.";
const hostedTokenReplacedMessage = ({ disabled }) => (disabled ? HOSTED_BOT_SETUP_RESET_MESSAGE : HOSTED_BOT_TOKEN_REPLACED_MESSAGE);
// How long a connection attempt may stay unconfirmed: the 20 minutes allowed
// for the Discord sign-in, and again for the owner's confirmation, plus a margin.
// The timer starts when the token is shared and is armed again when the sign-in
// returns, so the longest an attempt can last is the pending state's lifetime
// (AUTO_INVITE_PENDING_TTL_MS, 20 minutes) plus this: 41 minutes. The text the
// page shows says so (test/hostedBotAttemptLimitText.test.js). A write that fails when the timer
// fires is tried again every HOSTED_BOT_ATTEMPT_RETRY_MS, so the 41 minutes is when the console
// first tries; the text says it keeps trying.
const HOSTED_BOT_ATTEMPT_TTL_MS = 21 * 60 * 1000;
const HOSTED_BOT_ATTEMPT_RETRY_MS = 60 * 1000;
// Set while an attempt is open: until it is connected, or has ended.
let hostedBotAttemptTimer = null;
let hostedInviteTimer = null;
// Sends the saved role IDs to the hosted bot service and compares the two copies.
const hostedRoleSync = createHostedRoleSync(config, {
  onResult: ({ trigger, result, control, req }) => audit(config, req, "hosted-bot.roles.sync", {
    ok: result.state === "synced", trigger, state: result.state, ...(result.reason ? { reason: result.reason } : {}), ...(control ? { control } : {})
  })
});
// Ends a hosted connection at the service and here, and tries again what the service did
// not confirm.
const hostedUnregister = createHostedUnregister(config, {
  connecting: () => hostedBotAutoInviteStartInFlight || hostedBotAttemptTimer !== null,
  onResult: ({ source, trigger, outcome, req }) => audit(config, req, "hosted-bot.unregister", {
    ok: outcome.state === "removed", source, trigger, state: outcome.state, ...(outcome.reason ? { reason: outcome.reason } : {}), ...(outcome.bot ? { bot: outcome.bot } : {})
  })
});
const HOSTED_BOT_REMOVAL_RUNNING_MESSAGE = "This console is just being removed from the hosted bot service. Try again in a moment.";
const HOSTED_BOT_TOKEN_CHANGED_MESSAGE = "The bot token was replaced or deleted while the connection was being made, so nothing was connected. Start the connection again.";
// Which token each attempt of this process sent, by the attempt's name (controlKeyRef).
const hostedAttemptTokens = new Map();
const MAX_HOSTED_ATTEMPTS = 256;
const handoff = createHandoff({
  secret: config.discordBotHandoffSecret,
  botUrl: config.discordBotHandoffUrl,
  homeGuildId: config.discordHomeGuildId
});
if (handoff.misconfigured) {
  const detail = [
    handoff.missing?.length ? `missing: ${handoff.missing.join(", ")}` : "",
    handoff.invalid?.length ? `invalid: ${handoff.invalid.join(", ")}` : ""
  ].filter(Boolean).join("; ");
  console.warn(
    `Discord bot handoff is half-configured (${detail}) -- Discord sign-in is disabled until this is fixed. ` +
    "Set all of the handoff values -- runtime/secrets/discord-bot-handoff-secret.txt (or DISCORD_BOT_HANDOFF_SECRET), DISCORD_BOT_HANDOFF_URL (http/https), and the Discord home guild id -- or unset the handoff values entirely. Password sign-in is unaffected."
  );
}
// Separation of duties: one Discord role, one console tier. A role mapped to
// two tiers would make every holder the higher one (owner, if that is one of
// them). Refused at save, and refused here for a hand-edited .env -- Discord
// sign-in is disabled until the mapping is sound, never silently resolved.
if (config.discordConsoleRoleTierConflicts.length) {
  console.warn(
    `Discord role mapping is unsound. ${describeRoleTierConflicts(config.discordConsoleRoleTierConflicts)} ` +
    "Discord sign-in is disabled until each role maps to exactly one tier. Fix DISCORD_CONSOLE_*_ROLE_IDS in .env (or Settings, then Discord Sign In) and restart. Password sign-in is unaffected."
  );
}
const roleMappingUnsound = () => config.discordConsoleRoleTierConflicts.length > 0;
const roleMappingOperatorText = () =>
  `Discord sign-in is disabled because the role mapping gives one Discord role two different access levels. ${describeRoleTierConflicts(config.discordConsoleRoleTierConflicts)} ` +
  "Each role must map to exactly one of Owner, Admin, Moderator or Player. Open Settings, then Discord Sign In, correct the role IDs and restart the Console. Password sign-in still works.";
const roleMappingUnsoundPage = (req, res) => signedOutPage(req, res, 403, "unavailable", "role_mapping_unsound", roleMappingOperatorText());
const NO_TIER_SOURCE_OPERATOR = "Discord sign-in is not finished being set up: no Discord server has been chosen, so the console cannot decide what a Discord user may do. Sign in with the Console password and finish Discord setup (choose the server and map an Admin role).";
const HANDOFF_MISCONFIGURED_OPERATOR = "The Discord bot handoff is half-configured (see the startup warning in this log for the missing or invalid value). Complete the handoff configuration or remove it, then restart the Console." + " Password sign-in still works.";
const handoffMisconfiguredPage = (req, res) => signedOutPage(req, res, 403, "unavailable", "handoff_misconfigured", HANDOFF_MISCONFIGURED_OPERATOR);
const resolveOAuthTier = createOAuthTierResolver({
  bootstrap: {
    allowOwnerBootstrap: config.discordOAuthAllowOwnerBootstrap,
    homeGuildId: config.discordHomeGuildId,
    ownerAllowlist: config.discordOAuthOwnerAllowlist
  },
  handoff: handoff.enabled ? handoff : null,
  roleTiers: config.discordConsoleRoleTiers,
  requireMfaTiers: config.discordOAuthRequireMfaTiers
});
// Live re-validation. A Discord session's tier used to be fixed until it expired; this
// re-checks each signed-in user's Discord identity and roles every DISCORD_SESSION_REVALIDATE_SECONDS
// (default 30; 0 is refused and keeps the default) and revokes or demotes at once. Tokens are held in memory only.
// start() also runs one sweep at boot, so sessions restored from disk (which hold no token) end at once.
const sessionRevalidator = createSessionRevalidator({
  auth,
  fetchIdentity: (accessToken) => fetchDiscordIdentity({ accessToken, homeGuildId: config.discordHomeGuildId, apiBaseUrl: config.discordOAuthApiBaseUrl }),
  resolveTier: (identity) => resolveOAuthTier(identity),
  intervalMs: config.discordSessionRevalidateMs,
  audit: (event, data) => audit(config, "/internal/session-revalidate", event, { ok: event !== "auth.session.revoked", ...data })
});
// A start always begins a new security generation, so sessions kept on disk by the
// previous run (password and Discord alike) are not restored (#1787).
audit(config, "/internal/security-generation", "auth.sessions.ended", { ok: true, reason: auth.securityBoot.reason || "start", generation: auth.securityBoot.generation, count: auth.securityBoot.ended });
// A security setting changed while the console runs: end every session except the
// acting one, which is moved to a new session id and cookie under the new generation
// (the response carries the new Set-Cookie; the old id is dead), and say so in the
// audit log. Called BEFORE the setting is written: if the write then fails everyone is
// already signed out, which fails closed (pinned by a test).
function endSessionsForSecurityChange(req, reason, keepSession, res) {
  const { generation, ended, kept } = auth.bumpSecurityGeneration({ keepId: keepSession?.id });
  for (const id of ended) sessionRevalidator.forget(id);
  if (kept) {
    sessionRevalidator.transfer(kept.oldId, kept.id);
    if (res) setSessionCookie(res, kept, config, { maxAgeSeconds: Math.max(1, Math.ceil((kept.expiresAt - Date.now()) / 1000)) });
  }
  audit(config, req, "auth.sessions.ended", { ok: true, reason, generation, count: ended.length });
  return ended.length;
}
if (config.discordOAuthDisabled) auth.invalidateDiscordSessions(); // persisted sessions from before the disable
else sessionRevalidator.start();
// True when Discord sign-in can produce ANY tier: a handoff, a role mapping, or
// an enabled owner allowlist. With none of these the callback denies early
// rather than sending the user on a Discord round-trip that must fail.
// With a home guild set there is always at least one possible tier: its owner.
const discordTierSourceConfigured = () => handoff.enabled || Boolean(config.discordHomeGuildId);
const mutationRateLimiter = createMutationRateLimiter();
const apiKeyRateLimiter = createApiKeyRateLimiter({ globalMaxRequests: GLOBAL_RATE_LIMIT_PER_MINUTE });
// Failed bearer attempts are bucketed by client address under this cap, on a
// limiter of their own so pre-auth traffic cannot touch the per-key budget.
const API_KEY_AUTH_FAILURES_PER_MINUTE = 30;
const API_KEY_AUTH_THROTTLE_WINDOW_MS = 60 * 1000;
const apiKeyAuthFailureLimiter = createApiKeyRateLimiter({ globalMaxRequests: API_KEY_AUTH_FAILURES_PER_MINUTE * 200 });

// A capped bucket must not go silent — a sustained attacker would be
// invisible for as long as they kept trying. remoteIpOf has no
// X-Forwarded-For, so behind a proxy this is one bucket for everyone.
const apiKeyAuthThrottleNotices = new Map();

const writeRefusalNotedAt = new Map();
function shouldNoteWriteRefusal(sessionId, at = Date.now()) {
  const last = writeRefusalNotedAt.get(sessionId);
  if (last !== undefined && at - last < 60 * 1000) return false;
  if (writeRefusalNotedAt.size > 500) writeRefusalNotedAt.clear();
  writeRefusalNotedAt.set(sessionId, at);
  return true;
}
const writeGracedNotedAt = new Map();
function shouldNoteWriteGraced(sessionId, at = Date.now()) {
  const last = writeGracedNotedAt.get(sessionId);
  if (last !== undefined && at - last < 60 * 1000) return false;
  if (writeGracedNotedAt.size > 500) writeGracedNotedAt.clear();
  writeGracedNotedAt.set(sessionId, at);
  return true;
}
function shouldNoteApiKeyAuthThrottle(failureKey, at = Date.now()) {
  const last = apiKeyAuthThrottleNotices.get(failureKey);
  if (last && at - last < API_KEY_AUTH_THROTTLE_WINDOW_MS) return false;
  // Bounded cleanup: entries are only useful for one window, and the key space
  // is attacker-controlled, so prune whenever it grows past a sane size.
  if (apiKeyAuthThrottleNotices.size > 1000) {
    for (const [key, seen] of apiKeyAuthThrottleNotices) {
      if (at - seen >= API_KEY_AUTH_THROTTLE_WINDOW_MS) apiKeyAuthThrottleNotices.delete(key);
    }
  }
  apiKeyAuthThrottleNotices.set(failureKey, at);
  return true;
}
const apiKeys = createApiKeyStore({ file: config.apiKeysFile });
// Every API key refusal (scope, unknown route, rate limit) goes through here.
const apiKeyDenials = createApiKeyDenialRecorder({ audit, config, apiKeys });
const realtime = createRealtime();
const realtimeAgent = createRealtimeAgent({ repoRoot: config.repoRoot, health: () => realtime.health() });
const encryptedApi = createEncryptedApi({ repoRoot: config.repoRoot });
const consoleHttps = createConsoleHttps({ repoRoot: config.repoRoot, host: config.host, port: config.port });
// Proof that a restore was previewed, for the apply that follows it. In memory
// beside the sessions it is keyed by -- see the module header for why it is not
// persisted.
const restorePreviewReceipts = createRestorePreviewReceipts({ ttlMs: config.restorePreviewTtlMs });
const bridgeRateLimiter = createBridgeRateLimiter();

async function trustedPartitionsForCompletedStop(operation, payload = {}) {
  if (operation === "stopGameServersForDbWrites") return "all";
  if (operation === "sietchesRestartStop") {
    const partitionId = Number(payload.partitionId);
    return Number.isInteger(partitionId) && partitionId > 0 ? new Set([partitionId]) : new Set();
  }
  if (operation === "restartServiceStop" && ["survival", "survival-1"].includes(String(payload.service || "").toLowerCase())) {
    const targets = await duneDb.partitionRestartTargets(db);
    return new Set([...targets.entries()]
      .filter(([, target]) => target.map === "Survival_1" && target.dimensionIndex === 0)
      .map(([partitionId]) => partitionId));
  }
  return new Set();
}

// Deferred db read: db is assigned below and is reassignable on reconnect.
// Both flush paths go through flushQueuedGeneratorRefills/flushQueuedWaterRefills
// so a write lands in the audit log no matter which one applied it.
const tasks = new TaskManager(config, {
  // A restore replaces the schema; drop cached table/column lookups even when
  // it finished faster than the cache's maintenance-flag watcher can notice.
  onSettled: (task) => { if (/restore/i.test(task.operation)) db.schemaCache?.invalidate(); },
  // forceFresh on every leg: the tick's in-flight pass, if there is one, was
  // started before the map stopped and so observed it as still live. Reusing
  // that result here would report "nothing to flush" for the one window in
  // which the queued writes are actually safe to apply.
  onMapDown: async (operation, payload) => {
    const trustedDownPartitionIds = await trustedPartitionsForCompletedStop(operation, payload);
    // Base and vehicle queues are independent, but the same database snapshot
    // protects both destructive batches in this one write-safe window. Share
    // the in-flight promise so mixed batches cannot dump the whole database
    // twice in parallel.
    const ensureDeleteBackup = createSharedDeleteBackup(config.mockMode ? undefined : () =>
      runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "base-delete" } }));
    return flushBaseRefillQueues({
    // ignoreRetryBackoff: the poller's 60s backoff would otherwise skip an
    // entry for ~55 of every 60 seconds, so most restarts silently applied
    // nothing. Only this hook sets it; the poller keeps backing off.
    flushGenerators: () => flushQueuedGeneratorRefills({ forceFresh: true, ignoreRetryBackoff: true, trustedDownPartitionIds }),
    flushWater: () => flushQueuedWaterRefills({ forceFresh: true, ignoreRetryBackoff: true, trustedDownPartitionIds }),
    flushDeletes: () => flushQueuedBaseDeletes({ forceFresh: true, ignoreRetryBackoff: true, trustedDownPartitionIds, onBeforeApply: ensureDeleteBackup }),
    flushChildAccess: () => flushQueuedBaseChildAccess({ forceFresh: true, ignoreRetryBackoff: true, trustedDownPartitionIds }),
    // The task hook runs only after the requested map servers have positively
    // stopped. At that point an explicit admin delete may safely remove even a
    // stale Travel/backup/recovery row; the background poller stays
    // conservative and leaves those states queued while maps may be live.
    flushVehicleDeletes: () => flushQueuedVehicleDeletes({ forceFresh: true, allowBlockedStates: true, ignoreRetryBackoff: true, trustedDownPartitionIds, onBeforeApply: ensureDeleteBackup })
    });
  }
});

const dockerCleanupSchedule = createDockerCleanupSchedule(config, {
  busy: () => tasks.list().some(({ type, status }) =>
    ["storage", "updates", "setup"].includes(type) && ["queued", "running"].includes(status)),
  cleanup: () => runDune(config, buildDuneArgs("storageCleanupAutomatic"), {
    allowedExitCodes: [0, 75], timeoutMs: Math.max(config.commandTimeoutMs, 30 * 60 * 1000)
  }).catch((error) => ({ code: Number.isInteger(error.code) ? error.code : null })),
  onResult: (result) => audit(config, null, "server.storage.automatic-cleanup", result)
});

// Restarts are followed in the restart journal; update checks share the
// Updates page's caches (see TaskManager.readGameUpdateCheck).
const webhookNotifier = createWebhookNotifier({
  repoRoot: config.repoRoot,
  restartHistoryFile: config.restartHistoryFile,
  version: config.version,
  readGameUpdate: () => tasks.readGameUpdateCheck(),
  readConsoleUpdate: () => tasks.readConsoleUpdateCheck()
});
installAuditShutdownHooks();
let db = createDb(config);
const addonTesting = createAddonTesting(config, { mayPreview: (sessionId) => canTestAddons(auth.peekSessionById(sessionId)) });
const addonDeliveryService = createAddonDeliveryService(config, {
  canRun: (addonId, permission) => {
    try {
      assertInstalledAddonPermission(config, addonId, permission);
      return true;
    } catch {
      return false;
    }
  },
  deliver: (payload, context) => deliverAddonPayload(payload, context)
});
const publicDirectory = createPublicDirectoryReporter(config, { getDb: () => db });
const communityStats = createCommunityStats();
let carePackageAutoRunning = false;
let carePackageAutoLastRun = 0;
let carePackageAutoNextAllowedRun = 0;
// The 5s poll and the restart-task onMapDown hook both call every one of the
// flushes below and can overlap; refillBaseGenerators only locks existing fuel
// rows, so an empty generator has nothing to serialize two concurrent inserts
// against without a guard. Each flush is therefore wrapped in createSingleFlight
// rather than a boolean: a boolean serializes correctly but makes the hook's
// call a no-op whenever the tick is mid-pass, which is precisely when the hook
// matters -- see services/singleFlight.js.
let messageOfTheDayAutoRunning = false;
let messageOfTheDayAutoLastRun = 0;
let messageOfTheDayAutoNextAllowedRun = 0;
let playerAnnouncementsAutoRunning = false;
let playerAnnouncementsAutoLastRun = 0;
let playerAnnouncementsAutoNextAllowedRun = 0;
let restartQueueAutoRunning = false;
let restartQueueAutoLastRun = 0;
const memoryBalancer = createMemoryBalancer(config);
const deathPoller = createDeathPoller(config);
const combatHistory = createCombatHistory(db, { mockMode: config.mockMode });
const chatHistory = createChatHistory(config, { loadNames: () => loadChatContextNames(db) });
const combatAvailability = createCombatAvailability(config, db);
// Base appearance is the one leaf whose cost grows with the base (thousands of
// pieces): one query at a time per base and a short answer cache keep a
// dashboard polling many bases off the shared connection pool. 0 turns the cache
// off (ADMIN_APPEARANCE_BASE_CACHE_MS, parsed in appearance.js). The gate caps how
// many appearance answers hold a pooled connection at once.
const runAppearanceGated = createAppearanceGate();
const readBaseAppearance = createBaseAppearanceReader({ ttlMs: appearanceCacheMs(process.env.ADMIN_APPEARANCE_BASE_CACHE_MS), run: runAppearanceGated });
const appearanceWarned = new Map();
// One line per cause per minute, so an outage is visible in the log without a
// line for every poll.
function appearanceWarnOnce(cause) {
  const now = Date.now();
  if (now - (appearanceWarned.get(cause) || 0) < 60000) return;
  appearanceWarned.set(cause, now);
  console.warn("appearance read unavailable: " + cause);
}
const POSTGRES_UNAVAILABLE_MESSAGE = "Postgres is not running or is restarting. Wait for the database service to come back online, then refresh.";
const DEFAULT_ALWAYS_ON_STARTUP_PARALLELISM = 1;
const MAX_ALWAYS_ON_STARTUP_PARALLELISM = 16;
const BACKGROUND_SCAN_FAILURE_BACKOFF_MS = Math.max(30, Number(process.env.ADMIN_BACKGROUND_SCAN_FAILURE_BACKOFF_SECONDS || 60)) * 1000;
const addonJobScheduler = createAddonJobScheduler(config, {
  getDb: () => db,
  mutationLimiter: mutationRateLimiter,
  failureBackoffMs: BACKGROUND_SCAN_FAILURE_BACKOFF_MS
});
const landsraadMilestoneReconciler = createLandsraadMilestoneReconciler(config, { getDb: () => db });
const autoRefillScheduler = createAutoRefillScheduler({
  config,
  getDb: () => db,
  duneDb,
  failureBackoffMs: BACKGROUND_SCAN_FAILURE_BACKOFF_MS
});
const autoRefillWaterScheduler = createAutoRefillWaterScheduler({
  config,
  getDb: () => db,
  duneDb,
  failureBackoffMs: BACKGROUND_SCAN_FAILURE_BACKOFF_MS
});
const playerBanEnforcer = createPlayerBanEnforcer({
  config,
  getDb: () => db,
  duneDb,
  failureBackoffMs: BACKGROUND_SCAN_FAILURE_BACKOFF_MS
});
const scheduledMapMessages = createScheduledMapMessageScheduler(config, {
  deliver: (schedule) => deliverScheduledMapMessage(schedule),
  onResult: ({ schedule, manual, ok, skipped, error, result }) => {
    const target = `${schedule.mapName}.${schedule.dimension}`;
    const command = manual ? "scheduled-map-chat-now" : "scheduled-map-chat";
    const outcome = ok ? "published" : skipped ? "skipped" : "failed";
    audit(config, null, "admin.map-chat-schedule-delivery", { id: schedule.id, target, manual, ok, skipped: Boolean(skipped), recipients: result?.recipients || 0, error: error ? redact(String(error?.message || "Unexpected error.")) : "" });
    recordAdminHistory(config, { command, target, friendly: schedule.name || "Scheduled Map Message", path: "rmq:chat.map", result: outcome, message: schedule.message });
  }
});
const playerLoginMessages = createPlayerLoginMessages(config, {
  async resolveRecipients(actorIds) {
    const result = await duneDb.listPlayers(db, { actorIds, pageSize: actorIds.length, includeTotals: false });
    return result.rows || [];
  },
  async loadOnlinePlayers() {
    const result = await shareInFlight("online-players-10s", () => duneDb.listAllPlayers(db, { status: "online" }));
    return result.capabilities?.players && result.capabilities.statusFilterApplied ? result.rows : null;
  },
  resolveSender: () => ensureCarePackageServerPersona(db)
});

process.on("unhandledRejection", (error) => {
  console.error(`Unhandled background rejection: ${redact(error?.message || "Unexpected error.")}`);
});

// A connection attempt does not carry over a restart. Done before listening, so
// that no request is accepted with a token this replaces.
await endUnconfirmedHostedBotAttempt();
await hostedUnregister.start();
warnIfHostedAdapterClosed();
hostedRoleSync.start();

const logRequestTiming = createRequestTimingLogger();
const server = createServer(async (req, res) => {
  logRequestTiming(req, res);
  res.req = req;
  req.trustedClientAddress = tlsClientAddress(req, config.repoRoot);
  if (req.trustedClientAddress === null) {
    res.writeHead(403, { "content-type": "application/json" });
    // host-view: fixed (constant text)
    res.end(JSON.stringify({ error: "Invalid encrypted API forwarding identity." }));
    return;
  }
  if (config.allowedIps.length) {
    // Resolved once by clientIpOf(): a signed project-TLS identity wins; otherwise the
    // CONSOLE_TRUSTED_PROXY_IPS-aware resolution the login limiter uses (the raw
    // socket address made ADMIN_ALLOWED_IPS unusable behind a reverse proxy).
    const remoteIp = clientIpOf(req);
    if (!config.allowedIps.includes(remoteIp)) {
      res.writeHead(403, { "content-type": "application/json" });
      // host-view: fixed (constant text)
      res.end(JSON.stringify({ error: "Access denied: IP not in ADMIN_ALLOWED_IPS" }));
      return;
    }
  }
  try {
    if (req.url?.startsWith(ADDON_TEST_PREVIEW_PATH)) {
      const path = new URL(req.url, "http://localhost").pathname.slice(ADDON_TEST_PREVIEW_PATH.length);
      const [ticket, ...asset] = path.split("/");
      if (req.method !== "GET" || !/^[a-f0-9]{48}$/.test(ticket) || !asset.length) return json(res, 404, { error: "Not found" });
      return await serveAddonTestContent(req, res, ticket, addonTesting.content(ticket, decodeURIComponent(asset.join("/"))));
    }
    if (req.url?.startsWith("/api/")) {
      await handleApi(req, res);
      return;
    }
    serveStatic(config, req, res);
  } catch (error) {
    const payload = apiErrorPayload(error);
    json(res, payload.status, payload.body);
  }
}).listen(config.port, config.host, () => {
  void consoleHttps.resume();
  console.log(`${config.appName} API listening on http://${config.host}:${server.address().port}`);
  // Its own line: tests and outside scripts parse the URL out of the one above.
  const keyCount = apiKeys.list().length;
  console.log(`Console ${config.version} started; ${keyCount} API key${keyCount === 1 ? "" : "s"} loaded`);
  if (config.host === "0.0.0.0") {
    console.warn("Warning: ADMIN_BIND_HOST is 0.0.0.0 — the Web Console is reachable on all network interfaces.");
    console.warn("Set ADMIN_BIND_HOST to a specific LAN IP and/or set ADMIN_ALLOWED_IPS to restrict access.");
  }
  if (!config.authDisabled) {
    console.log("Initial admin password is stored in runtime/secrets/admin-web-password.txt");
  }
  // informational only -- never blocks boot, and TOTP login is
  // unaffected by a detected rollback (verifyTotpToken self-heals). Only
  // recovery-code login enforces anything, at the moment it's actually used.
  secondFactor.checkForRollback().then(({ detected }) => {
    if (detected) {
      console.warn("Warning: the console's second-factor state file appears older than a previously observed version (possibly a restored backup).");
      console.warn("Recovery codes will be invalidated automatically the next time one is used. Consider regenerating them now from Settings.");
    }
  }).catch(() => {});
  scheduleBootAutoStart();
  recoverRestartQueue();
  publicDirectory.start();
  if (discordAdapterEnabled(config)) {
    initializeDiscordAdapterSchema(db).catch((error) => {
      console.warn(`Discord adapter schema initialization failed: ${redact(error?.message || "Unexpected error.")}`);
    });
  }
  ensureExchangeHistory(db).catch((error) => {
    console.warn(`Market transaction recorder initialization failed: ${redact(error?.message || "Unexpected error.")}`);
  });
  migrateCoriolisRegionFields().catch((error) => {
    console.warn(`Coriolis cycle start region migration deferred: ${redact(error?.message || "Unexpected error.")}`);
  });
  runBackgroundTick("Player playtime tracker", trackPlaytimeAndActivity);
  if (!config.mockMode) runBackgroundTick("Server activity wallets", () => observeActivityWallets(db));
});

runBackgroundTick("Combat history", () => combatHistory.tick());
setInterval(() => { void combatHistory.tick(); }, 30_000).unref?.();
setInterval(() => { void chatHistory.tick(); }, 5000).unref?.();

// Reconcile periodically because a Funcom database migration can recreate the
// fulfilled-orders table and thereby remove third-party triggers. The service
// caches successful checks for five minutes, and capture failures themselves
// are isolated inside PostgreSQL so they can never reject a game transaction.
setInterval(() => {
  runBackgroundTick("Market transaction recorder", () => ensureExchangeHistory(db));
  if (!config.mockMode) runBackgroundTick("Server activity wallets", () => observeActivityWallets(db));
}, 5 * 60_000).unref?.();

setInterval(() => {
  runBackgroundTick("Player ban enforcement", () => playerBanEnforcer.tick());
  runBackgroundTick("Player playtime tracker", trackPlaytimeAndActivity);
  runBackgroundTick("Care Package auto-grant", carePackageAutoTick);
  runBackgroundTick("Message of the Day", messageOfTheDayAutoTick);
  runBackgroundTick("Player login messages", () => playerLoginMessages.tick());
  runBackgroundTick("Player announcements", playerAnnouncementsAutoTick);
  runBackgroundTick("Addon scheduled jobs", () => addonJobScheduler.tick());
  runBackgroundTick("Addon queued deliveries", () => addonDeliveryService.tick());
  runBackgroundTick("Scheduled map messages", () => scheduledMapMessages.tick());
  runBackgroundTick("Landsraad milestone preset", () => landsraadMilestoneReconciler.tick());
  // Daily, but gated inside the tick like every other long-period job here.
  // Costs one small file read when no base is enrolled, and no database query.
  runBackgroundTick("Bases auto-refill", () => autoRefillScheduler.tick());
  runBackgroundTick("Bases water auto-refill", () => autoRefillWaterScheduler.tick());
  runBackgroundTick("Restart queue", restartQueueAutoTick);
  if (!config.mockMode) runBackgroundTick("Automatic Docker cleanup", () => dockerCleanupSchedule.tick());
}, 10000).unref?.();

setInterval(() => {
  runBackgroundTick("Webhook notifications", () => webhookNotifier.tick());
}, 15_000).unref?.();

setInterval(() => {
  if (!memoryBalancer.publicState().enabled) return;
  runBackgroundTick("Memory balancer", () => memoryBalancer.tick());
}, memoryBalancer.intervalMs).unref?.();

setInterval(() => {
  if (deathPoller.enabled && deathPoller.tick) runBackgroundTick("Death poller", () => deathPoller.tick());
}, deathPoller.intervalMs).unref?.();

if (deathPoller.enabled) deathPoller.init(db, config.repoRoot).catch(() => {});

// Queued generator refills apply while their map is down. This polls instead of
// hooking the restart tasks because stop-all.sh removes the Postgres container
// alongside the game servers, so there is no post-stop moment when the console
// could still write: the window it waits for is a reachable database with no
// live server on that partition, which start-all.sh opens well before the map
// servers boot. Polling also covers restarts the console never initiated
// (scheduler, IP change, CLI). Idle cost is one small file read per tick.
const generatorRefillFlushIntervalMs = Number(process.env.ADMIN_REFILL_FLUSH_INTERVAL_MS);
setInterval(() => {
  // Two independent checks in the same tick rather than two setIntervals: an
  // idle queue costs one more cheap file read, not a new timer. Each queue's
  // check must stand alone -- an early return keyed on one queue's length
  // would silently skip the other whenever only it had pending entries.
  if (duneDb.listQueuedGeneratorRefills(config.repoRoot).length) {
    runBackgroundTick("Generator refill flush", () => flushQueuedGeneratorRefills());
  }
  if (duneDb.listQueuedWaterRefills(config.repoRoot).length) {
    runBackgroundTick("Water refill flush", () => flushQueuedWaterRefills());
  }
  if (duneDb.listQueuedBaseDeletes(config.repoRoot).length) {
    runBackgroundTick("Base delete flush", () => flushQueuedBaseDeletes());
  }
  // Size check, not a full parse: this queue carries a payload and can sit
  // waiting for days -- see hasQueuedBaseChildAccess.
  if (duneDb.hasQueuedBaseChildAccess(config.repoRoot)) {
    runBackgroundTick("Base permission flush", () => flushQueuedBaseChildAccess());
  }
  if (duneDb.listQueuedVehicleDeletes(config.repoRoot).length) {
    runBackgroundTick("Vehicle delete flush", () => flushQueuedVehicleDeletes());
  }
}, Number.isFinite(generatorRefillFlushIntervalMs) && generatorRefillFlushIntervalMs > 0 ? generatorRefillFlushIntervalMs : 5000).unref?.();

// Every queued-refill write goes through here so it is audited whichever path
// triggered it: the tick above, or the restart task runner's onMapDown hook.
// These are real writes to player property, so an unaudited one is not acceptable.
const flushQueuedGeneratorRefills = createSingleFlight(async ({ ignoreRetryBackoff = false, trustedDownPartitionIds } = {}) => {
  const result = await duneDb.flushGeneratorRefills(db, config.repoRoot, { ignoreRetryBackoff, trustedDownPartitionIds });
  for (const entry of result.flushed || []) audit(config, null, "bases.flush-queued-refill", entry);
  return result;
}, { waitTimeoutMs: mapWriteFlushTimeoutMs() });

// Same reasoning as flushQueuedGeneratorRefills, for the water queue.
const flushQueuedWaterRefills = createSingleFlight(async ({ ignoreRetryBackoff = false, trustedDownPartitionIds } = {}) => {
  const result = await duneDb.flushWaterRefills(db, config.repoRoot, { ignoreRetryBackoff, trustedDownPartitionIds });
  for (const entry of result.flushed || []) audit(config, null, "bases.flush-queued-water-refill", entry);
  return result;
}, { waitTimeoutMs: mapWriteFlushTimeoutMs() });

// Same reasoning as flushQueuedGeneratorRefills, for the base permission
// queue. These change who can open a player's doors, so an unaudited apply is
// not acceptable either.
const flushQueuedBaseChildAccess = createSingleFlight(async ({ ignoreRetryBackoff = false, trustedDownPartitionIds } = {}) => {
  const result = await duneDb.flushBaseChildAccess(db, config.repoRoot, { ignoreRetryBackoff, trustedDownPartitionIds });
  for (const entry of result.flushed || []) audit(config, null, "bases.flush-queued-child-access", entry);
  return result;
}, { waitTimeoutMs: mapWriteFlushTimeoutMs() });

// Same guard reasoning as flushQueuedGeneratorRefills. The one full-database
// safety backup for this pass happens inside flushBaseDeletes's onBeforeApply
// hook -- lazily, at most once, immediately before the first entry that is
// actually about to be deleted, not merely because the queue is non-empty.
const flushQueuedBaseDeletes = createSingleFlight(async ({ ignoreRetryBackoff = false, trustedDownPartitionIds, onBeforeApply } = {}) => {
  const result = await duneDb.flushBaseDeletes(db, config.repoRoot, {
    ignoreRetryBackoff,
    trustedDownPartitionIds,
    // Matches databaseQuery's explicit mock-mode guard: this runs as a
    // background tick, not through directDbMutation, so it is not skipped
    // for free the way a request-time delete's backup call is.
    onBeforeApply: config.mockMode
      ? undefined
      : onBeforeApply || (() => runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "base-delete" } }))
  });
  for (const entry of result.flushed || []) audit(config, null, "bases.flush-queued-delete", entry);
  if (result.backupFailed) {
    audit(config, null, "bases.flush-queued-delete-backup-failed", { error: result.error, pending: result.pending });
  }
  return result;
}, { waitTimeoutMs: mapWriteFlushTimeoutMs() });

// Same guard reasoning as flushQueuedBaseDeletes, for the vehicle queue.
// allowBlockedStates reaches the pass through createSingleFlight, which hands
// each call's options to the run function. Only the map-down hook sets it, and
// that hook always sets forceFresh too, so it never rides along on a reused
// in-flight result that was started without it.
const flushQueuedVehicleDeletes = createSingleFlight(async ({ allowBlockedStates = false, ignoreRetryBackoff = false, trustedDownPartitionIds, onBeforeApply } = {}) => {
  const result = await duneDb.flushVehicleDeletes(db, config.repoRoot, {
    allowBlockedStates,
    ignoreRetryBackoff,
    trustedDownPartitionIds,
    onBeforeApply: config.mockMode
      ? undefined
      : onBeforeApply || (() => runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "vehicle-delete" } }))
  });
  for (const entry of result.flushed || []) audit(config, null, "vehicles.flush-queued-delete", entry);
  if (result.backupFailed) {
    audit(config, null, "vehicles.flush-queued-delete-backup-failed", { error: result.error, pending: result.pending });
  }
  return result;
}, { waitTimeoutMs: mapWriteFlushTimeoutMs() });

function runBackgroundTick(label, fn) {
  Promise.resolve()
    .then(fn)
    .catch((error) => {
      const message = String(error?.message || "Unexpected error.");
      if (/connect|database|relation|container|rabbitmq|docker|ECONNREFUSED|ECONNRESET|Connection terminated/i.test(message)) return;
      console.error(`${label} background task failed: ${redact(message)}`);
    });
}

async function trackPlaytimeAndActivity() {
  await duneDb.trackPlayerPlaytime(db);
  if (!config.mockMode) runBackgroundTick("Server activity sessions", () => observeActivitySessions(db));
}

function serverActivityAccess(session) {
  return canOpenServerActivity(session) && evaluate(session, "admin:activity:read");
}

function scheduleBootAutoStart() {
  if (config.mockMode) return;
  setTimeout(() => {
    void maybeAutoStartStackOnBoot();
  }, 5000).unref?.();
}

async function unverifiedJourneyBuild() {
  return journeyCatalogUnverifiedBuild(await readSteamBuildId({ repoRoot: config.repoRoot }));
}

async function editPlayerJourney(playerId, body, edit) {
  const build = await unverifiedJourneyBuild();
  if (build && body.confirmedBuild !== build) {
    throw new Error(`The journey catalog has not been verified for server build ${build}. Reload the Journey tab and confirm this build before applying the change.`);
  }
  return edit(db, playerId, body, loadJourneyTagsData(config.repoRoot));
}

async function maybeAutoStartStackOnBoot() {
  if (!resolveAutoStartBattlegroup(config.repoRoot)) {
    console.log("Boot auto-start skipped because automatic Battlegroup startup is disabled.");
    return;
  }
  if (!isSetupComplete()) {
    console.log("Boot auto-start skipped because first-time setup is not complete.");
    return;
  }
  const mainContainers = [
    "dune-postgres",
    "dune-rmq-admin",
    "dune-rmq-game",
    "dune-text-router",
    "dune-director",
    "dune-server-gateway",
    "dune-server-survival-1",
    "dune-server-overmap"
  ];
  const names = await dockerPsNames().catch((error) => {
    console.error(`Boot auto-start skipped: ${redact(error?.message || "Unexpected error.")}`);
    return [];
  });
  if (mainContainers.some((name) => names.includes(name))) return;

  const child = spawn("runtime/scripts/start-all.sh", [], {
    cwd: config.repoRoot,
    shell: false,
    detached: true,
    env: { ...process.env }
  });
  readOutputLines(child.stdout, text => process.stdout.write(`[boot-autostart] ${text}`));
  readOutputLines(child.stderr, text => process.stderr.write(`[boot-autostart] ${text}`));
  child.on("error", (error) => console.error(`Boot auto-start failed: ${redact(error?.message || "Unexpected error.")}`));
  child.on("close", (code) => {
    if (code === 0) console.log("Boot auto-start completed.");
    else if (code === 2) console.log("Boot auto-start skipped because manual stop is active for this Linux boot.");
    else console.error(`Boot auto-start exited with code ${code}.`);
  });
}

function isSetupComplete() {
  return existsSync(resolve(config.repoRoot, ".env"))
    && existsSync(resolve(config.secretsDir, "funcom-token.txt"))
    && existsSync(resolve(config.generatedDir, "battlegroup.env"));
}

async function isInitializedStackPresent() {
  if (isSetupComplete()) return true;
  // Game files installed is not the same as this host was deployed:
  // install-assets writes them so a host that never deployed can receive a
  // restore. The token is what still covers the case these exist for -- a
  // configured host that lost a generated file.
  if (
    existsSync(resolve(config.secretsDir, "funcom-token.txt")) &&
    (
      existsSync(resolve(config.generatedDir, "image-tags.env")) ||
      existsSync(resolve(config.generatedDir, "server-catalog.json")) ||
      existsSync(resolve(config.generatedDir, "partition-catalog.json"))
    )
  ) return true;
  try {
    const names = await dockerPsNames();
    // Every container here is evidence that this host has actually been
    // deployed. dune-orchestrator is deliberately NOT: it is the console's own
    // helper, it runs on a host that has never deployed anything, and counting
    // it made a machine with no game files, no Funcom token and no Battlegroup
    // identity report itself as fully set up -- hiding the wizard that is the
    // only way to deploy one.
    return names.some((name) => [
      "dune-postgres",
      "dune-rmq-admin",
      "dune-rmq-game",
      "dune-text-router",
      "dune-director",
      "dune-server-gateway",
      "dune-server-survival-1",
      "dune-server-overmap"
    ].includes(name));
  } catch {
    return false;
  }
}

function dockerPsNames() {
  return new Promise((resolveNames, rejectNames) => {
    const child = spawn("docker", ["ps", "--format", "{{.Names}}"], { cwd: config.repoRoot, shell: false });
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => child.kill("SIGTERM"), 10000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", rejectNames);
    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        rejectNames(new Error(stderr.trim() || `docker ps failed with exit ${code}`));
        return;
      }
      resolveNames(stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
    });
  });
}

// Second authorization gate, for a route whose action depends on the request
// BODY. actionForRoute runs in handleApi's gate with no body in hand, so a
// route spanning two blast radii (POST /api/database/query: SELECT vs DROP)
// resolves to the safer one there; the handler calls this afterwards with the
// narrower action. Re-runs BOTH gate checks -- policy engine, then the key's
// scope map. Additive only: it can narrow access, never widen it.
//
// Returns true when the principal may proceed. On false the 403 is ALREADY
// written and the caller must return immediately -- in particular before the
// rate-limit tick and the pre-write backup, side effects an unauthorized
// caller must not be able to trigger.
function requireAction(req, res, action) {
  const session = req.authSession;
  if (!session || !evaluate(session, action)) {
    json(res, 403, { error: "Your account does not have permission to access this resource." });
    return false;
  }
  if (req.authApiKey && !apiKeys.allows(req.authApiKey, action)) {
    apiKeyDenials.refuse(req, res, json, req.authApiKey, action);
    return false;
  }
  return true;
}

// GET /api/bases | /api/vehicles | /api/storage for the `player` tier: only the
// assets the caller owns (permission rank 1; not co-owned, not shared). The
// scope comes from the linked character, never from the request.
function playerOwnedAssetsRoute(res, session, path, url) {
  return dbJson(res, () => playerOwnedAssetsBody({ duneDb, db, session, path, query: Object.fromEntries(url.searchParams), linkInstructions: PLAYER_LINK_INSTRUCTIONS }));
}

async function handleApi(req, res) {
  const url = new URL(req.url, "http://localhost");
  const path = url.pathname;

  // Unauthenticated, so it names no version or build id (the signed-out auth state does not either).
  // `dune console restart|reload` sends the build id it expects as ?build=<id> and gets back only
  // whether this process serves that build, so a leftover older container that took the port cannot
  // pass as the new one. Without the query, or from an older build, the answer is the plain {ok:true}.
  if (path === "/api/health") {
    const expected = url.searchParams.get("build");
    const body = { ok: true, app: config.appName };
    // Past the per-address bound the answer is the plain {ok:true}: liveness probes keep working, the comparison waits.
    const ownCheck = isRestartScriptHealthCheck(req);
    const healthLimiter = ownCheck ? healthRestartCheckLimiter : healthBuildLimiter;
    const healthKey = ownCheck ? "health-build:restart-script" : `health-build:${remoteIpOf(req) || "unknown"}`;
    if (expected && healthLimiter.check(healthKey).allowed) {
      healthLimiter.record(healthKey);
      body.match = expected.length <= 64 && expected === readConsoleBuildId(config.staticDir, config.version);
    }
    return json(res, 200, body);
  }
  if (path === "/api/auth/state") {
    const session = auth.readSession(req);
    // The session is the one this request's cookie just validated. The response goes through json(), which
    // reads the viewer from req.authSession: without this the Owner's own state is scrubbed like a stranger's.
    if (session) req.authSession = session;
    // Live, not baked into publicConfig: true when setup wrote a config the
    // running process has not loaded yet (it reads .env only at boot). Lets the
    // sign-in page show "configured -- restart pending" rather than re-offer
    // setup, which is the loop an operator hits between finalize and restart.
    const discordSetupPendingRestart = !config.discordOAuthConfigured && existsSync(resolve(config.generatedDir, "discord-setup-pending-restart"));
    // Same "live, not baked into
    // publicConfig" reasoning as discordSetupPendingRestart above --
    // discordOAuthSoftDisabledInProcess takes effect immediately for the
    // acting session's own requests, but without exposing it here, any
    // OTHER open tab/session polling this route kept seeing the stale
    // boot-time discordOAuthConfigured=true and would click through to a
    // confusing 404 instead of a clear "temporarily disabled" state.
    // `scope` lets a reloaded page tell an enrollment/re-setup session apart
    // from a normal one: without it the client treated the restricted session
    // as signed in and rendered a console where every route is 403.
    const info = {
      ...publicConfigForSession(config, session),
      discordSetupPendingRestart,
      discordOAuthConfigured: config.discordOAuthConfigured && !discordOAuthSoftDisabledInProcess,
      discordOAuthDisabled: config.discordOAuthDisabled || discordOAuthSoftDisabledInProcess,
    };
    // A signed-out caller gets only what the login page draws: the app name,
    // whether password sign-in is on, one Discord-on flag and the CSRF token
    // (#1796). The instance id, exact version, build id and the disabled /
    // pending-restart detail go to a signed-in session only.
    const signedOutView = {
      appName: info.appName,
      passwordSignInEnabled: !config.authDisabled,
      discordOAuthConfigured: info.discordOAuthConfigured,
    };
    // A two-factor enrollment or re-setup session ("scope" set) is not a full
    // session: it is told what the signed-out page is told, plus what its setup
    // screen draws (the version and the port numbers). No instance id, build id,
    // install directory or Discord detail.
    const fullSession = Boolean(session) && !session.scope;
    const visible = fullSession ? info : session ? {
      ...signedOutView,
      version: info.version,
      qaPreviewSha: info.qaPreviewSha,
      port: info.port,
      ports: info.ports,
    } : signedOutView;
    return json(res, 200, { ...(fullSession ? { instanceId: consoleInstanceId } : {}), authenticated: Boolean(session), csrfToken: session?.csrf || null, scope: session?.scope || null, serverActivity: serverActivityAccess(session), config: visible });
  }
  if (path === "/api/auth/login" && req.method === "POST") {
    const loginUrl = sanitizedUrl(req, "/api/auth/login");
    // A known browser, or a password session already held, is counted on its own.
    const knownBrowserId = deviceCookies.verify(req);
    const heldSession = knownBrowserId ? null : auth.peekSession(req);
    const trustedKey = knownBrowserId ? `device:${knownBrowserId}` : (heldSession && !heldSession.userId && !heldSession.scope ? `session:${heldSession.id}` : null);
    const loginLimiter = trustedKey ? knownBrowserLoginLimiter : loginRateLimiter;
    const rateKey = trustedKey || loginRateLimitKey(req);
    // Merged during the 2026-09-21 upstream rebase: the null-body guard is
    // this branch's own fix; passwordMatches() is awaited because auth.js's
    // merged version is upstream's newer async implementation (scrypt-file
    // support), not this branch's old synchronous one.
    const body = (await readJson(req)) || {}; // guard: readJson returns null for a literal `null` body
    // reserve()/release() bound concurrent password verifications per client
    // (upstream's limiter); the success counter is only reset after the whole
    // login completes (grantPasswordSession below), because a correct password
    // is not yet a finished login when a second factor is enrolled.
    const rate = loginLimiter.reserve(rateKey);
    if (!rate.allowed) {
      // The bucket (the known browser's own, or the shared address) is part of the throttle key.
      auditRefusal(req, "auth.login", "rate_limited", { path: "/api/auth/login", status: 429, bucket: trustedKey || "address" });
      return json(res, 429, { error: "Too many sign-in attempts. Try again shortly." }, { "retry-after": String(rate.retryAfterSeconds) });
    }
    try {
      if (!config.authDisabled && !(await auth.passwordMatches(body.password))) {
        loginLimiter.recordFailure(rateKey);
        // One action name for every failed sign-in; the reason says why.
        audit(config, loginUrl, "auth.login", { ok: false, reason: "bad_password" });
        return json(res, 401, { error: "Incorrect password. Please try again!" });
      }
    } finally {
      rate.release();
    }
    // Grants a normal, fully-authenticated owner session. Used both when TOTP
    // isn't in play at all and when it's in play but not required for this
    // particular login (see call sites below) -- written once so a future
    // change to what a successful login grants can't land in only some of
    // them (requireFreshTier3Proof's own header describes exactly this
    // three-copies failure mode for a smaller preamble).
    const grantPasswordSession = () => {
      loginLimiter.recordSuccess(rateKey);
      const session = auth.makeSession();
      setSessionCookie(res, session, config);
      appendSetCookie(res, deviceCookies.issue(knownBrowserId, { secure: config.secureCookies })); // this browser is now a known one
      audit(config, sanitizedUrl(req, "/api/auth/login", session), "auth.login", { ok: true });
      // Created just now, after the password matched: the Owner's own login reply is not scrubbed as a stranger's.
      req.authSession = session;
      return json(res, 200, { authenticated: true, csrfToken: session.csrf, serverActivity: serverActivityAccess(session), config: publicConfigForSession(config, session) });
    };
    // Password OK. Tier 3 (RFC §2.3/§4) offers an OPTIONAL TOTP second factor --
    // owner-initiated from Settings (POST /api/auth/2fa/enable), never forced
    // here. authDisabled (dev) also keeps the old single-factor path.
    if (config.authDisabled || !config.consoleTotpEnabled) {
      return grantPasswordSession();
    }
    let configured;
    try {
      configured = await secondFactor.isConfigured();
    } catch (err) {
      // Corrupt or newer-version second-factor state -> fail closed, grant
      // nothing (a corrupt file must never let the password through without the
      // factor; a newer-version file must never be "fixed" by deletion).
      loginLimiter.recordFailure(rateKey);
      return secondFactorUnavailable(res, loginUrl, req, err);
    }
    if (!configured) {
      // Nothing enrolled -> nothing to verify, so a correct password alone
      // completes login, exactly like the flag-off path above.
      //
      // This used to mandatorily redirect into enrollment instead (RFC §4):
      // review feedback was that a self-hosted admin tool
      // forcing MFA with no opt-out is a real adoption blocker. Tracked in
      // issue #665. Enrollment is now exclusively owner-initiated via
      // POST /api/auth/2fa/enable (Settings -> Two-Factor Authentication),
      // which mints the same enroll-scope session this branch used to mint
      // automatically -- /api/auth/2fa/setup and /confirm are unchanged.
      return grantPasswordSession();
    }
    // Enrolled: a TOTP code OR a recovery code must accompany the password.
    const totpCode = String(body.totpCode || "").trim();
    const recoveryCode = String(body.recoveryCode || "").trim();
    if (!totpCode && !recoveryCode) {
      // Prompt for the second factor. This branch is METERED (recordFailure):
      // without it, a password-holder could probe/write audit lines unbounded.
      // The normal two-step UI flow is unaffected -- completing the login calls
      // recordSuccess, which clears the bucket; only 8 abandoned password-only
      // posts inside 15 minutes (never finishing a login) would trip the limit.
      loginLimiter.recordFailure(rateKey);
      audit(config, loginUrl, "auth.login", { ok: false, reason: "totp_missing" });
      return json(res, 401, { totpRequired: true, recoveryAvailable: true, error: "Enter your authenticator code, or use a recovery code if you have lost your device." });
    }
    if (recoveryCode && !totpCode) {
      // Recovery login (RFC §2.3): password + one unused recovery code. The code
      // substitutes for the TOTP factor ONLY, never the password. Because the
      // operator's authenticator is presumed lost, a successful recovery login
      // does NOT grant a normal session -- it issues a restricted re-setup
      // session that forces enrolling a fresh TOTP secret (and regenerates the
      // recovery-code set), per §2.3.
      let consumed;
      try {
        consumed = await secondFactor.consumeRecoveryCode(recoveryCode);
      } catch (err) {
        loginLimiter.recordFailure(rateKey);
        return secondFactorUnavailable(res, loginUrl, req, err);
      }
      if (!consumed.ok) {
        loginLimiter.recordFailure(rateKey);
        if (consumed.reason === "reset_detected") {
          // the store detected its own file had moved backward in time
          // (a restored older backup) and wiped the entire recovery-code set
          // rather than risk honoring a resurrected, previously-spent code.
          // Named separately from the generic auth.login audit line below --
          // this is a security-relevant event on its own, not a login failure.
          audit(config, loginUrl, "auth.second-factor-reset-detected", { via: "recovery-code-consumption" });
          return json(res, 401, {
            recoveryFailed: true,
            error: "The recovery-code state on this console appears to have been restored from an older backup, so all existing recovery codes have been invalidated for safety. Sign in with your authenticator app instead, then regenerate recovery codes from Settings.",
          });
        }
        if (consumed.reason === "recovery_pending") {
          // A recovery was already started from a different code (review
          // finding, upstream PR #201, 2026-09-08) -- every sibling code is
          // refused while it is pending, so this is not "wrong code", it's
          // "recovery already in progress". Named separately so the operator
          // isn't told to "check for typos" against a code that may be fine.
          audit(config, loginUrl, "auth.login", { ok: false, reason: "recovery_pending" });
          return json(res, 401, { recoveryFailed: true, error: `A recovery was already started with a different code. Sign in with that code to restart it, or wait ${waitPhrase(consumed.retryAfterSeconds)} for it to expire, then try again.` });
        }
        audit(config, loginUrl, "auth.login", { ok: false, reason: `recovery_${consumed.reason}` });
        return json(res, 401, { recoveryFailed: true, error: "That recovery code was not accepted. Check for typos, or use a different unused code." });
      }
      loginLimiter.recordSuccess(rateKey);
      // expectedFactorVersion snapshots the factor this resetup session is
      // allowed to replace -- see auth.js's makeSession doc and
      // secondFactorStore.js's commit() for why this must be factorVersion,
      // not epoch (review finding, upstream PR #201, 2026-09-06).
      // One re-setup session at a time, and none that outlives the recovery.
      auth.invalidateResetupSessions();
      const ttlMs = Math.min(consumed.expiresAt - Date.now(), config.enrollmentSessionTtlMs);
      const session = auth.makeSession({ tier: "enroll", scope: "resetup", ttlMs, renewable: false, expectedFactorVersion: consumed.factorVersion });
      setSessionCookie(res, session, config, { maxAgeSeconds: Math.ceil(ttlMs / 1000) });
      audit(config, loginUrl, "auth.recovery-code-consumed", { ok: true, resumed: consumed.resumed });
      return json(res, 200, { resetupRequired: true, csrfToken: session.csrf });
    }
    let verify;
    try {
      verify = await secondFactor.verifyTotpToken(totpCode, nowSeconds());
    } catch (err) {
      loginLimiter.recordFailure(rateKey);
      return secondFactorUnavailable(res, loginUrl, req, err);
    }
    if (!verify.ok) {
      loginLimiter.recordFailure(rateKey);
      audit(config, loginUrl, "auth.login", { ok: false, reason: `totp_${verify.reason}` });
      if (verify.reason === "recovery_pending") {
        // The old authenticator is refused while a reset is pending. The
        // recovery field stays available: the code that started the reset
        // restarts it.
        return json(res, 401, { totpRequired: true, recoveryAvailable: true, error: midRecoveryMessage(verify.retryAfterSeconds) });
      }
      if (verify.reason === "locked") {
        return json(res, 429, { totpRequired: true, recoveryAvailable: true, error: `${codeLimitMessage(verify.retryAfterSeconds)} A recovery code also works.` }, { "retry-after": String(verify.retryAfterSeconds) });
      }
      if (verify.reason === "replay") {
        // #596: the sibling requireFreshTier3Proof already splits this reason
        // out with its own message -- login didn't, so a replay here (the
        // RFC-mandated forced first login right after enrollment reuses the
        // still-displayed confirm code, which IS a replay) sent the operator
        // hunting a clock problem they don't have, and charged the limiter
        // for a mistake that was never made.
        return json(res, 401, { totpRequired: true, recoveryAvailable: true, error: "That code was already used. Wait for your authenticator to show the next one, then try again." });
      }
      return json(res, 401, { totpRequired: true, recoveryAvailable: true, error: "That authenticator code was not accepted. Check your device's clock and enter the current code." });
    }
    return grantPasswordSession();
  }
  // Enrollment-only sessions (RFC §4) may reach ONLY the enrollment endpoints
  // plus /me and /logout. This single allowlist guard sits above every
  // authenticated route -- including the pre-gate /api/auth/... data routes (e.g.
  // /characters) that only call requireAuth -- so a restricted session can never
  // escape its scope through a route handled before the central policy gate.
  // (/health, /state, /login are public and sit above this.) Skipped entirely
  // when the flag is off -- no enroll session can exist, so the readSession is
  // pure overhead.
  if (config.consoleTotpEnabled) {
    const enrollSession = auth.readSession(req);
    if (enrollSession && SETUP_SCOPES.has(enrollSession.scope)) {
      if (!ENROLL_ALLOWED.has(path)) {
        const enrollmentMessage = "Finish setting up two-factor authentication before using the console.";
        // A browser navigation (for example a stale Discord sign-in return opened from history while
        // a re-setup is open) gets a readable page, not raw JSON; a script request keeps the JSON.
        // The answer depends on Accept, so a shared cache must key on it.
        if (acceptsHtmlPage(req)) return html(res, 403, oauthErrorPage(enrollmentMessage, "Finish Two-Factor Setup"), { vary: "Accept" });
        return json(res, 403, { enrollmentRequired: true, error: enrollmentMessage }, { vary: "Accept, Accept-Encoding" });
      }
    }
  }
  if (path === "/api/auth/logout" && req.method === "POST") {
    const session = auth.requireAuth(req, res);
    if (!session) return;
    void qaUpdates.logout(session.id);
    auth.invalidateSession(session.id); // destroy server-side, not just the cookie
    sessionRevalidator.forget(session.id); // and drop the Discord token held for it
    clearSessionCookie(res, config);
    // #1778: make the next Discord sign-in from this browser show Discord's
    // screen instead of silently reusing the same Discord account.
    appendSetCookie(res, oauthInteractiveCookie({ secure: Boolean(config.secureCookies) }));
    // The session is already gone, so name it here: the row says who signed out.
    audit(config, sanitizedUrl(req, "/api/auth/logout", session), "auth.logout", { ok: true });
    return json(res, 200, { ok: true });
  }
  // ---- Tier 3 mandatory-TOTP enrollment (RFC §4) ----
  // Reachable only with the short-lived enrollment-only session issued by /login
  // when no second factor is configured. Two steps: setup (generate + show the
  // secret/QR) then confirm (verify a code, commit the factor, show recovery
  // codes once, end the enrollment session and force a fresh password+TOTP login).
  if (path === "/api/auth/2fa/setup" && req.method === "POST") {
    const session = requireEnrollmentSession(req, res);
    if (!session) return;
    const { secretBytes, base32 } = generateTotpSecret();
    session.pendingTotpSecret = secretBytes; // held server-side on the in-memory session only
    // #690: SERVER_TITLE is read live from the .env FILE via
    // readSetupConfigValues(), not process.env -- docker-compose.web.yml's
    // environment: block is a fixed console-specific allowlist that does not
    // (and should not) carry every operator-set game-server value, and this
    // is the established pattern this codebase already uses for exactly
    // that class of value (see publicDirectory.js's identical fileEnv read).
    // An earlier version of this fix baked SERVER_TITLE into boot-time
    // config.totpIssuer via process.env, which silently never worked for
    // the same reason.
    const issuer = String(readSetupConfigValues().SERVER_TITLE || "").trim() || config.totpIssuer;
    const otpauthUri = provisioningUri({ secretBase32: base32, accountName: "console-admin", issuer });
    const qrCodeDataUri = await provisioningQrDataUri(otpauthUri);
    audit(config, sanitizedUrl(req, "/api/auth/2fa/setup"), "auth.2fa.setup", { ok: true });
    return json(res, 200, { secret: base32, otpauthUri, qrCodeDataUri }, { "cache-control": "no-cache, no-store, must-revalidate", pragma: "no-cache", expires: "0" });
  }
  if (path === "/api/auth/2fa/cancel" && req.method === "POST") {
    const session = requireEnrollmentSession(req, res);
    if (!session) return;
    const parent = session.enrollmentParentId && auth.readSessionById(session.enrollmentParentId);
    session.confirmingTotp = true;
    let configured;
    try { configured = await secondFactor.isConfigured(); }
    finally { session.confirmingTotp = false; }
    if (!parent || configured || !auth.readSessionById(session.id) || !auth.readSessionById(parent.id)) {
      return json(res, 409, { error: "Two-factor setup changed. Sign in again to continue." });
    }
    auth.invalidateSession(session.id);
    auth.invalidateSession(parent.id);
    const resumed = auth.makeSession(parent);
    sessionRevalidator.transfer(parent.id, resumed.id);
    setSessionCookie(res, resumed, config);
    audit(config, req, "auth.2fa.cancel", { ok: true });
    return json(res, 200, { authenticated: true, csrfToken: resumed.csrf }, { "cache-control": "no-store" });
  }
  if (path === "/api/auth/2fa/confirm" && req.method === "POST") {
    const session = requireEnrollmentSession(req, res);
    if (!session) return;
    if (!session.pendingTotpSecret) {
      return json(res, 400, { error: "Start two-factor setup first, then enter a code from your authenticator." });
    }
    // A wrong code here used to cost nothing: verifyTotpMatch runs entirely
    // in-memory against session.pendingTotpSecret with no lockout, so an
    // attacker holding the enrollment cookie (review finding) could try the
    // full 6-digit space against a live secret for the whole session TTL.
    // Keyed by session id, not client address: the secret being guessed is
    // scoped to this one session, so a shared-IP false lockout would gain
    // nothing an address-keyed bucket would avoid.
    const confirmRateKey = `2fa-confirm:${session.id}`;
    const confirmRate = credentialProofRateLimiter.check(confirmRateKey);
    if (!confirmRate.allowed) {
      auditRefusal(req, "auth.2fa.confirm", "rate_limited", { path: "/api/auth/2fa/confirm", session, status: 429 });
      return json(res, 429, { error: "Too many attempts. Wait a few minutes, then try again." }, { "retry-after": String(confirmRate.retryAfterSeconds) });
    }
    const body = (await readJson(req)) || {}; // guard: readJson returns null for a literal `null` body
    if (!requireEnrollmentSession(req, res)) return;
    const code = String(body.code || "").trim();
    const confirmMatch = verifyTotpMatch(session.pendingTotpSecret, code, nowSeconds());
    if (!confirmMatch.valid) {
      credentialProofRateLimiter.recordFailure(confirmRateKey);
      audit(config, sanitizedUrl(req, "/api/auth/2fa/confirm", session), "auth.2fa.confirm", { ok: false, reason: "invalid_code" });
      return json(res, 401, { error: "That code was not accepted. Check your device's clock and enter the current code." });
    }
    credentialProofRateLimiter.recordSuccess(confirmRateKey);
    // First-time enrollment uses enroll() (create-if-absent, so a concurrent
    // enrollment can't be clobbered); recovery re-setup uses commit() (the factor
    // already exists but its device is lost, so overwrite the secret and issue a
    // fresh recovery-code set, invalidating any remaining old codes -- §2.3).
    const isResetup = session.scope === "resetup";
    // Seed lastUsedCounter with the confirm code's matched step: the RFC (§4)
    // forbids reusing the confirm-time code at the forced first login, and the
    // seed makes the store reject it as a replay (UI copy: wait for the next
    // code).
    let result;
    session.confirmingTotp = true;
    try {
      result = isResetup
        ? await secondFactor.commit(session.pendingTotpSecret, { initialCounter: confirmMatch.counter, expectedFactorVersion: session.expectedFactorVersion })
        : await secondFactor.enroll(session.pendingTotpSecret, { initialCounter: confirmMatch.counter });
    } catch (err) {
      session.confirmingTotp = false;
      // A corrupt or newer-than-supported store surfacing here must fail closed
      // (never "healed" by overwriting), exactly as the login path does -- not
      // fall through to a generic 500. commit() re-throws these now; enroll()
      // always did.
      //
      // #594: this used to ALSO audit manually right here (a generic
      // "store_unavailable" reason under "auth.2fa.confirm") before calling
      // secondFactorUnavailable() below with no action argument, which
      // defaults to "auth.login" and audits a SECOND row -- a phantom login
      // failure for anyone filtering auth.login, and the real
      // second_factor_unavailable/second_factor_version reason invisible to
      // anyone filtering auth.2fa.confirm. Passing the action through gives
      // exactly one, correctly-named, more specific row.
      return secondFactorUnavailable(res, sanitizedUrl(req, "/api/auth/2fa/confirm"), req, err, "auth.2fa.confirm");
    }
    if (!result.ok) {
      // enroll() only: already_configured -- another session enrolled first.
      // commit() only: stale_generation -- a DIFFERENT recovery (resetup)
      // session already replaced the authenticator since this one started
      // (review finding, upstream PR #201, 2026-09-06) -- this session's
      // pendingTotpSecret is discarded, never written. Either way, end this
      // session; the operator signs in with the factor that actually won.
      auth.invalidateSession(session.id);
      clearSessionCookie(res, config);
      audit(config, sanitizedUrl(req, "/api/auth/2fa/confirm", session), "auth.2fa.confirm", { ok: false, reason: result.reason });
      const message = result.reason === "stale_generation"
        ? "This authenticator was already replaced from a different recovery session. Sign in with the new authenticator, or start recovery again if you no longer have it."
        : "Two-factor was already set up on this console. Sign in again with your authenticator.";
      return json(res, 409, { error: message });
    }
    // Show recovery codes once and revoke sessions predating the new factor.
    // Settings enrollment rotates its freshly proven owner into a new session;
    // recovery re-setup still requires a fresh password+TOTP login.
    //
    // Every OTHER standing password/TOTP session is revoked here too (review
    // finding, upstream PR #201, 2026-09-08): a session created under the OLD
    // factor is not a Tier-3-credential-holder's session created under the
    // NEW one, for both enrollment (a session that predates 2FA existing at
    // all should not survive it turning on) and resetup (an attacker holding
    // a stolen pre-recovery cookie must not stay logged in once the operator
    // has replaced the compromised authenticator). Scoped the same way
    // password rotation already scopes it -- every OTHER password/TOTP
    // session, Discord/passkey sessions untouched -- since this endpoint
    // itself never authenticates via a normal password/TOTP session (it's
    // reached only through an enroll/resetup-scope session, which
    // invalidateSession() below already ends), there is no "acting session"
    // to except.
    // Only Settings enrollment has a fresh-password-proven owner to resume.
    // Recovery setup keeps its existing requirement for a fresh login.
    const parent = session.enrollmentParentId && auth.readSessionById(session.enrollmentParentId);
    const sessionsRevoked = auth.invalidatePasswordSessions();
    auth.invalidateSession(session.id);
    let resumed;
    if (parent) {
      auth.invalidateSession(parent.id);
      resumed = auth.makeSession(parent);
      sessionRevalidator.transfer(parent.id, resumed.id);
    } else {
      clearSessionCookie(res, config);
    }
    endSessionsForSecurityChange(sanitizedUrl(req, "/api/auth/2fa/confirm"), isResetup ? "second_factor_replaced" : "second_factor_enrolled", resumed, res); // sets the resumed session's cookie
    if (isResetup) {
      // Any OTHER outstanding recovery session is now definitely stale -- its
      // own confirm would be caught by commit()'s expectedFactorVersion check
      // regardless, but ending it here surfaces a clean "sign in again"
      // instead of a generation-mismatch error at the end of a full
      // re-enrollment attempt (review finding, upstream PR #201, 2026-09-06).
      auth.invalidateResetupSessions(session.id);
    }
    audit(config, sanitizedUrl(req, "/api/auth/2fa/confirm"), "auth.2fa.confirm", { ok: true, resetup: isResetup });
    audit(config, sanitizedUrl(req, "/api/auth/2fa/confirm"), "auth.2fa-confirmed.sessions-revoked", { resetup: isResetup, count: sessionsRevoked });
    audit(config, sanitizedUrl(req, "/api/auth/2fa/confirm"), isResetup ? "settings.totp-regenerated" : "settings.totp-setup", { ok: true });
    return json(res, 200, { [isResetup ? "reconfigured" : "enrolled"]: true, recoveryCodes: result.codes, ...(resumed ? { authenticated: true, csrfToken: resumed.csrf } : {}) }, { "cache-control": "no-cache, no-store, must-revalidate", pragma: "no-cache", expires: "0" });
  }
  // Authenticated second-factor state for the settings UI. The client needs
  // this BEFORE it submits a credential action -- inferring enrollment
  // from a failed request is what left the password form unable to satisfy the
  // server. False whenever the flag is off (or auth is disabled), so the UI
  // never asks for a code the server would ignore.
  //
  // `unavailable` is reported separately rather than collapsing an
  // unreadable store into `false`. secondFactorStore's contract says callers
  // must not treat a throw as "not configured" -- doing so hides the
  // authenticator field AND the whole Two-Factor section at exactly the moment
  // 2FA state is broken, which for a SecondFactorVersionError (a deploy
  // rollback, where the state is GOOD) is precisely when the operator needs the
  // recovery controls. This route still does not throw -- an unreadable store
  // must not take the console down -- but it says "unknown", not "no".
  if (path === "/api/auth/me") {
    const session = auth.requireAuth(req, res);
    if (!session) return;
    let secondFactorEnrolled = false;
    // NOT named `secondFactorUnavailable`: that is the module-level 503
    // helper, and a local binding of the same name shadows it for this whole
    // block. Nothing here calls it today, but the credential routes established
    // the pattern `catch (err) { secondFactorUnavailable(res, ...) }`, so a
    // maintainer later hardening this route from "silently unknown" to
    // "audit + 503" would reach for that name and get a TypeError on an auth
    // surface.
    let factorStoreUnavailable = false;
    if (config.consoleTotpEnabled && !config.authDisabled) {
      try {
        secondFactorEnrolled = await secondFactor.isConfigured();
      } catch {
        factorStoreUnavailable = true;
      }
    }
    return json(res, 200, {
      user: {
        id: session.userId || "local-owner",
        username: session.username || "Admin",
        displayName: session.displayName || session.username || "Admin",
        tier: session.tier || "owner",
        guildId: session.guildId || ""
      },
      scope: session.scope || null,
      secondFactorEnrolled,
      secondFactorUnavailable: factorStoreUnavailable,
      // A saved change that only a console restart applies (#1786), shown to
      // those who may read settings. In memory on purpose: the restart itself
      // is what clears it.
      consoleRestartPending: evaluate(session, "settings:read") ? consoleRestartPending : null,
      // What the policy engine will allow this session, so the UI can hide what
      // a 403 would refuse anyway. Enrollment-scope sessions get nothing, and so
      // does a session whose tier the policy engine does not recognise: evaluate()
      // denies it everything, so reporting owner's actions here (the old
      // `tier || "owner"`) would show a UI the server then refuses.
      allowedActions: SETUP_SCOPES.has(session.scope) ? [] : resolveAllowedActions(resolveSessionTier(session))
    });
  }
  if (path === "/api/auth/discord/start" && req.method === "GET") {
    const startUrl = new URL(req.url || "", "http://localhost");
    // Setup mode (the first-run flow in rfc-console-auth.md): reachable only
    // from an owner session, needs the application (id/secret/redirect) but not
    // yet a home guild, and the callback will mint NO session for it -- it only
    // hands the operator's identity and guild list back to this owner session.
    if (startUrl.searchParams.get("setup") === "1") {
      // The callback mints NO session and resolves no tier in setup mode -- it
      // hands the operator's identity and guild list back to the owner session
      // that started the round-trip.
      // The admin password comes FIRST: without it, anyone who owns some Discord
      // server could point this console at it and become its owner.
      const ownerSession = auth.requireAuth(req, res);
      if (!ownerSession) return;
      if ((ownerSession.tier || "owner") !== "owner" || SETUP_SCOPES.has(ownerSession.scope)) {
        return json(res, 403, { error: "Only the console owner can set up Discord sign-in." });
      }
      // Same guard as the hosted-bot start route: this GET is exempt from the
      // CSRF token, so a navigation started by another site is refused.
      if (isCrossSiteNavigation(req)) {
        audit(config, sanitizedUrl(req, "/api/auth/discord/start"), "auth.oauth.start", { ok: false, purpose: "setup", reason: "cross_site_navigation" });
        return signedOutPage(req, res, 403, "crossSite", "cross_site_navigation", "Start this connection from the console's Settings page.");
      }
      // This setup-mode branch is a third gate point (alongside the plain
      // start and callback routes below) and must check the in-process
      // disable flags too -- without it, the embedded wizard's own
      // still-mounted "active"/"authorize" step link could keep completing
      // real OAuth round-trips through this exact URL during the
      // disable/forget restart window, defeating the "immediate, no-window
      // cutoff" guarantee for this one path specifically.
      const setupApplication = readDiscordSetupApplication();
      if (!setupApplication.ready || config.discordOAuthDisabled || discordOAuthSoftDisabledInProcess || discordOAuthForgottenInProcess) {
        return json(res, 400, { error: "This console has no Discord application yet. Set DISCORD_OAUTH_CLIENT_ID, DISCORD_OAUTH_CLIENT_SECRET and DISCORD_OAUTH_REDIRECT_URI in .env (like a bot's), or enter them on the setup screen." });
      }
      // Setup mode requires an authenticated owner session, but that owner
      // cookie could be stolen/replayed -- it must not get an unrated
      // exemption the normal login branch below does not have (this branch
      // used to issue pending states with no rate check at all).
      const setupKey = loginRateLimitKey(req);
      const setupStartRate = oauthStartRateLimiter.check(setupKey);
      if (!setupStartRate.allowed) {
        audit(config, sanitizedUrl(req, "/api/auth/discord/start"), "auth.oauth.start", { ok: false, purpose: "setup", reason: "rate_limited" });
        return json(res, 429, { error: "Too many Discord sign-in attempts from this address. Wait a minute, then try again." }, { "retry-after": String(setupStartRate.retryAfterSeconds) });
      }
      oauthStartRateLimiter.record(setupKey);
      const pending = oauthPendingStates.issue(undefined, { purpose: "setup", sessionId: ownerSession.id, owner: setupKey, applicationVersion: setupApplication.version });
      if (!pending) return json(res, 429, { error: "Too many Discord sign-in sessions in progress. Try again in a moment." });
      const setupPrompt = startPromptFor(startUrl, parseCookies(req.headers.cookie || ""));
      res.setHeader("Set-Cookie", [oauthStateCookie(pending.state), ...(setupPrompt.afterLogout ? [clearOAuthInteractiveCookie({ secure: Boolean(config.secureCookies) })] : [])]);
      res.writeHead(302, { Location: buildAuthorizeUrl({ clientId: setupApplication.clientId, redirectUri: setupApplication.redirectUri, state: pending.state, codeChallenge: pending.challenge, prompt: setupPrompt.prompt }) });
      res.end();
      audit(config, sanitizedUrl(req, "/api/auth/discord/start"), "auth.oauth.start", { ok: true, purpose: "setup", ...(setupPrompt.interactive ? { interactive: true } : {}) });
      return;
    }
    if (!config.discordOAuthConfigured || discordOAuthSoftDisabledInProcess) {
      return json(res, 404, { error: "Discord sign-in is not available right now." });
    }
    if (handoff.misconfigured) {
      // Don't send the user on a Discord round-trip the callback will
      // refuse anyway (half-configured handoff -- see handleOAuthCallback).
      audit(config, sanitizedUrl(req, "/api/auth/discord/start"), "auth.oauth.start", { ok: false, reason: "handoff_misconfigured" });
      return handoffMisconfiguredPage(req, res);
    }
    // With a configured handoff, the bot is the sole tier source and the role
    // mapping env vars are documented as ignored entirely (.env.example) --
    // stale DISCORD_CONSOLE_*_ROLE_IDS left over from before switching to
    // handoff mode must not disable a working handoff.
    if (!handoff.enabled && roleMappingUnsound()) {
      audit(config, sanitizedUrl(req, "/api/auth/discord/start"), "auth.oauth.start", { ok: false, reason: "role_mapping_unsound" });
      return roleMappingUnsoundPage(req, res);
    }
    const startKey = loginRateLimitKey(req);
    const rate = oauthCallbackRateLimiter.check(startKey);
    if (!rate.allowed) {
      auditRefusal(req, "auth.oauth.start", "rate_limited", { path: "/api/auth/discord/start", status: 429 });
      return json(res, 429, { error: "Too many sign-in attempts. Please wait a few minutes, then try again." }, { "retry-after": String(rate.retryAfterSeconds) });
    }
    const startRate = oauthStartRateLimiter.check(startKey);
    if (!startRate.allowed) {
      audit(config, sanitizedUrl(req, "/api/auth/discord/start"), "auth.oauth.start", { ok: false, reason: "rate_limited" });
      return json(res, 429, { error: "Too many Discord sign-in attempts from this address. Wait a minute, then try again." }, { "retry-after": String(startRate.retryAfterSeconds) });
    }
    oauthStartRateLimiter.record(startKey);
    // Keyed by client so a flood from one address can only ever evict its own
    // pending states, never another user's in-flight sign-in (oauth.js).
    const pending = oauthPendingStates.issue(undefined, { owner: startKey });
    if (!pending) {
      return json(res, 429, { error: "Too many Discord sign-in sessions in progress. Try again in a moment." });
    }
    const { state, challenge } = pending;
    const signInPrompt = startPromptFor(startUrl, parseCookies(req.headers.cookie || ""));
    res.setHeader("Set-Cookie", [oauthStateCookie(state), ...(signInPrompt.afterLogout ? [clearOAuthInteractiveCookie({ secure: Boolean(config.secureCookies) })] : [])]);
    const authorizeUrl = buildAuthorizeUrl({ clientId: config.discordOAuthClientId, redirectUri: config.discordOAuthRedirectUri, state, codeChallenge: challenge, prompt: signInPrompt.prompt });
    res.writeHead(302, { Location: authorizeUrl });
    res.end();
    audit(config, sanitizedUrl(req, "/api/auth/discord/start"), "auth.oauth.start", { ok: true, ...(signInPrompt.interactive ? { interactive: true } : {}) });
    return;
  }
  if (path === "/api/auth/discord/callback") {
    if ((!config.discordOAuthAppConfigured && !readDiscordSetupApplication().ready) || config.discordOAuthDisabled || discordOAuthSoftDisabledInProcess || discordOAuthForgottenInProcess) {
      return json(res, 404, { error: "Discord sign-in is not available right now." });
    }
    return handleOAuthCallback(req, res);
  }
  if (isDiscordAdapterRoute(path)) {
    return handleDiscordAdapterRoute({ req, res, path, config, readJson, json, db });
  }
  // A restart asked for with the one-time token the disable/forget/enable routes
  // hand back (#1786). Runs before requireAuth because disabling Discord sign in
  // ends the Discord session that would otherwise have to ask for the restart.
  // A token that is wrong, spent or expired is not an answer by itself: the
  // banner always sends the token it stored, so a still-signed-in owner more than
  // 15 minutes later must fall through to the session route below (CSRF and the
  // settings:write gate included). Only a request with no usable session is refused here.
  if (path === "/api/setup/discord-restart" && req.method === "POST" && req.headers["x-console-restart-token"]) {
    // Unauthenticated, so bounded like a bad API key: per address, counting failures
    // only, and the failure audit row is written once per window, not per attempt.
    const attemptKey = `restart-token:${remoteIpOf(req) || "unknown"}`;
    const presented = req.headers["x-console-restart-token"];
    const issuedTo = consoleRestartTokens.peek(presented);
    if (issuedTo) {
      // A valid token is never held back by the failure limiter: someone else's wrong
      // guesses from a shared address must not lock out the owner who holds the token.
      // It is spent only once the helper has really started (the callback below);
      // when none can start (no Compose project), one is already running, or the
      // helper fails to start, it stays valid for a retry until it expires.
      const outcome = scheduleConsoleRestart(config.port, { onStarted: () => consoleRestartTokens.consume(presented) });
      audit(config, sanitizedUrl(req, "/api/setup/discord-restart"), "setup.discord-restart", { ok: outcome !== "unavailable", via: "restart-token", issuedTo, outcome });
      return consoleRestartReply(res, outcome);
    }
    // Not the live token. A signed-in caller with settings:write is decided by the
    // session route below (the banner always sends the token it stored); that is not a
    // failed guess and is never limited here. Only a caller with no usable session is
    // refused, and only these count towards the per-address limit.
    const fallbackSession = auth.readSession(req);
    if (!fallbackSession || !evaluate(fallbackSession, "settings:write")) {
      const gate = restartTokenFailureLimiter.check(attemptKey, RESTART_TOKEN_FAILURES_PER_MINUTE);
      if (!gate.allowed) {
        if (shouldNoteApiKeyAuthThrottle(`${attemptKey}:throttled`)) {
          audit(config, sanitizedUrl(req, "/api/setup/discord-restart"), "setup.discord-restart", { ok: false, via: "restart-token", throttled: true, afterFailures: RESTART_TOKEN_FAILURES_PER_MINUTE });
        }
        return json(res, 429, { error: "Too many failed restart attempts. Try again shortly." }, { "retry-after": String(gate.retryAfterSeconds) });
      }
      restartTokenFailureLimiter.record(attemptKey, RESTART_TOKEN_FAILURES_PER_MINUTE);
      if (shouldNoteApiKeyAuthThrottle(`${attemptKey}:invalid`)) {
        audit(config, sanitizedUrl(req, "/api/setup/discord-restart"), "setup.discord-restart", { ok: false, via: "restart-token" });
      }
      return json(res, 403, { error: "That restart request is no longer valid. Sign in and restart the Console from Settings." });
    }
  }
  if (isPublicOrMeshI18nRoute(path, req.method)) {
    return handleI18nRoute({ req, res, path, url, config, auth, apiKeys, refuseApiKeyScope: apiKeyDenials.refuse, readJson, json });
  }

  // Runs BEFORE requireAuth: that couples session lookup with a CSRF check,
  // and CSRF does not apply to bearer auth. Returns null when there is no
  // bearer header so cookie requests fall through untouched; an invalid one
  // returns 401 rather than falling through, which would let a stale key ride
  // a logged-in session.
  const bearer = apiKeys.authenticate(req);
  if (bearer?.error) {
    // Rate-limited and audited by client address, mirroring /api/auth/login.
    // Brute-forcing a 256-bit secret is infeasible, but a failed credential
    // used to produce no signal at all -- nothing to alert on, nothing to see
    // afterwards. The limiter is keyed by address because a refused request
    // has no key id to attribute it to.
    // Its OWN limiter, not the per-key one: failures come from unauthenticated
    // clients, so counting them in the shared bucket let anyone with a bogus
    // header drain the ceiling and 429 every legitimate key -- reintroducing
    // the starvation the global-ceiling fix closed, from in front of the door.
    const failureKey = `apikey-auth:${remoteIpOf(req) || "unknown"}`;
    const failureRate = apiKeyAuthFailureLimiter.record(failureKey, API_KEY_AUTH_FAILURES_PER_MINUTE);
    if (!failureRate.allowed) {
      // audit() is a synchronous mkdirSync + appendFileSync carrying req.url, so a
      // row per attempt is an unbounded write for anyone who can reach the port.
      if (shouldNoteApiKeyAuthThrottle(failureKey)) {
        audit(config, req, "auth.api-key-failed", { reason: bearer.error, throttled: true, afterFailures: API_KEY_AUTH_FAILURES_PER_MINUTE });
      }
      return json(res, 429, { error: "Too many failed API key attempts. Try again shortly." }, { "retry-after": String(failureRate.retryAfterSeconds) });
    }
    audit(config, req, "auth.api-key-failed", { reason: bearer.error });
    return json(res, bearer.status, { error: bearer.error });
  }
  if (bearer) {
    const rate = apiKeyRateLimiter.record(bearer.key.id, bearer.key.rateLimitPerMinute);
    if (!rate.allowed) {
      apiKeyDenials.rateLimited(req, bearer.key, rate);
      return json(res, 429, { error: "This API key has exceeded its request limit. Try again shortly." }, { "retry-after": String(rate.retryAfterSeconds) });
    }
  }

  const session = bearer?.session || auth.requireAuth(req, res);
  if (!session) {
    // 401 (no session) or 403 (CSRF) from requireAuth. Reads are not audited; a refused write is.
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method || "")) {
      const known = auth.readSession(req);
      auditRefusal(req, "request.refused", known ? "csrf" : "no_session", { session: known || undefined, status: res.statusCode });
    }
    return;
  }
  req.authSession = session;
  // Stashed for requireAction(), the second gate a body-dependent route runs
  // once it knows its narrower action. It carries the authenticated record
  // itself rather than an id to look up again, so the second check cannot
  // resolve to a different (or newly revoked) key than the first one did.
  req.authApiKey = bearer?.key || null;

  // A Discord-derived session's tier is re-checked with Discord before any change (#1781):
  // without this, a member whose role was just removed keeps acting until the next sweeps
  // notice. A demotion found here updates `session` in place, so the policy check below
  // already sees the new tier. Password sessions (no userId) and API keys are not Discord's.
  if (!bearer && session.userId && !session.scope && !["GET", "HEAD", "OPTIONS"].includes(req.method || "")) {
    const live = await sessionRevalidator.confirmForWrite({ id: session.id, userId: session.userId, tier: session.tier, scope: null });
    if (!live.ok) {
      // "unconfirmed" can repeat as fast as a client retries, so it is noted at most once a minute per session.
      if (live.reason === "revoked" || shouldNoteWriteRefusal(session.id)) {
        audit(config, sanitizedUrl(req, path), "auth.session.write-refused", { ok: false, reason: live.reason, cause: live.cause || null, tier: session.tier, action: actionForRoute(path, req.method) || null });
      }
      if (live.reason === "revoked") {
        return json(res, 401, { error: "Your Discord roles no longer allow access to this console. Sign in again." });
      }
      return json(res, 503, { error: "The console could not confirm your Discord roles just now, so nothing was changed. Try again in a moment, or sign in with the console password." }, { "retry-after": "5" });
    }
    // Let through on the 60 s grace while Discord could not answer: leave a row (no tokens), noted at most once a minute per session.
    if (live.graced && shouldNoteWriteGraced(session.id)) {
      audit(config, sanitizedUrl(req, path), "auth.session.write-graced", { ok: true, tier: session.tier, action: actionForRoute(path, req.method) || null });
    }
  }

  const action = actionForRoute(path, req.method);
  // A key gets its own answer for a route the console does not know: the
  // account message below sent key owners looking at the wrong thing.
  if (bearer && !action) return apiKeyDenials.refuse(req, res, json, bearer.key, null);
  // Record an actionable denial for integrations that previously had these scopes.
  if (bearer && OWNER_BACKUP_ACTIONS.has(action)) return apiKeyDenials.refuse(req, res, json, bearer.key, action);
  if (!action || !evaluate(session, action)) {
    auditWriteRefusal(req, "forbidden");
    return json(res, 403, { error: "Your account does not have permission to access this resource." });
  }
  req.authAction = action;
  // Second gate for the `player` tier: deny by default, independent of
  // the stored IAM policy. Everything listed in playerScope.js is scoped to the
  // caller in its own handler; nothing else is reachable.
  if (session.tier === "player" && !playerMayCall(req.method, path)) {
    auditWriteRefusal(req, "forbidden");
    return json(res, 403, { error: "Your account does not have permission to access this resource." });
  }
  // A route that moved to another action still asks for the earlier one too
  // (actions.js), from the policy engine and from a key's scopes alike.
  const earlierAction = earlierActionForRoute(path, req.method);
  if (earlierAction && !requireAction(req, res, earlierAction)) return;
  // The key's own scope grid, applied on top of the policy engine. This is the
  // check that actually constrains a key (see the tier comment in apiKeys.js).
  // settings:* and database:* are denied inside allows(), so a key can never
  // reach the routes below that mint, list or revoke keys.
  if (bearer) {
    if (!apiKeys.allows(bearer.key, action)) {
      return apiKeyDenials.refuse(req, res, json, bearer.key, action);
    }
    apiKeys.recordUse(bearer.key.id, remoteIpOf(req));
  }

  if (req.method === "GET" && (path.endsWith("/stream") || path.endsWith("/download"))) {
    guardStream(req, res, action);
  }

  if (path === "/api/setup/state") return json(res, 200, await setupState(undefined, { includeDiscordSettings: principalMay(req, "settings:read"), session: req.authSession }));
  if (path === "/api/setup/preflight" && req.method === "POST") return json(res, 200, await preflight(config));
  if (path === "/api/setup/write-config" && req.method === "POST") return writeConfig(req, res);
  if (path === "/api/setup/save-token" && req.method === "POST") return saveToken(req, res);
  if (path === "/api/setup/save-oauth-secret" && req.method === "POST") return saveOAuthClientSecret(req, res);
  if (path === "/api/setup/discord-finalize" && req.method === "POST") return discordSetupFinalize(req, res, session);
  if (path === "/api/setup/discord-restart" && req.method === "POST") {
    // Reuses the same self-recreate the web-port change uses (a detached helper
    // container rebuilds and brings this one back), so an operator can finish
    // Discord setup without touching the host. Guarded by
    // the settings:write gate above (the owner tier by default).
    audit(config, sanitizedUrl(req, "/api/setup/discord-restart"), "setup.discord-restart", { ok: true, ...({ tier: session.tier || "owner" }) });
    return consoleRestartResponse(res);
  }
  if (path === "/api/setup/discord-identity" && req.method === "GET") {
    // The wizard's server picker. Only ever the identity captured by THIS
    // session's own setup round-trip; never anyone else's, never persisted.
    const captured = session.pendingDiscordSetup;
    if (!captured) return json(res, 404, { error: "No Discord identity has been captured for this session yet. Continue with Discord first." });
    // Same 10-minute limit as discordSetupFinalize(): an old capture left in a
    // long-lived owner session is neither shown nor kept.
    if (setupIdentityExpired(captured)) {
      delete session.pendingDiscordSetup;
      return json(res, 400, { error: "Your Discord sign-in is too old to use. Connect with Discord again, then save within 10 minutes.", requiresAuthorization: true });
    }
    return json(res, 200, { user: { id: captured.userId, username: captured.username, mfaEnabled: captured.mfaEnabled }, guilds: captured.guilds });
  }
  if (path === "/api/setup/write-oauth-config" && req.method === "POST") return writeOAuthConfig(req, res);
  if (path === "/api/setup/init" && req.method === "POST") return task(req, res, "setup", "init", {});
  if (path === "/api/setup/tasks") return json(res, 200, { tasks: tasks.list().filter((entry) => mayReadTask(req, entry)).map(publicTask) });
  if (path === "/api/public-directory/status") return json(res, 200, publicDirectory.publicState());
  if (path === "/api/setup/community-stats") return json(res, 200, await communityStats.get());
  if (path.startsWith("/api/setup/tasks/")) return taskRoute(req, res, path);

  if (path === "/api/server/status") return serverStatusRoute(res, url, session);
  if (path === "/api/server/performance") return json(res, 200, await collectPerformanceSnapshot(config.repoRoot));
  if (path === "/api/server/restart-history" && req.method === "GET") {
    const scope = url.searchParams.get("scope") ?? "all";
    const page = Number(url.searchParams.get("page") ?? 1);
    const limit = Number(url.searchParams.get("pageSize") ?? 100);
    if (!["all", "battlegroup", "map", "service"].includes(scope) || !Number.isSafeInteger(page) || page < 1 || ![25, 50, 100].includes(limit)) {
      return json(res, 400, { error: "Invalid restart history filters." });
    }
    return json(res, 200, { ...readRestartHistory(config, { page, limit, scope }),
      canClear: !bearer && evaluate(session, "admin:restart-history:clear") }, { "cache-control": "private, no-store" });
  }
  if (path === "/api/server/restart-history" && req.method === "DELETE") {
    if (!applyMutationRateLimit(req, res, "server.restart-history.clear")) return;
    const body = await readJson(req);
    if (body?.confirmation !== "CLEAR RESTART HISTORY") return json(res, 400, { error: "Please confirm clearing restart history." });
    await clearRestartHistory(config);
    audit(config, req, "server.restart-history.clear", { ok: true });
    return json(res, 200, { ok: true });
  }
  if (path === "/api/server/readiness") return readinessRoute(res, url);
  if (path === "/api/server/ports") return commandJson(res, "ports");
  if (path === "/api/server/services") return commandJson(res, "services");
  if (path === "/api/server/doctor") return safeCommandJson(res, "doctor");
  if (path === "/api/server/storage/cleanup-schedule" && req.method === "GET") {
    const canConfigure = evaluate(session, "server:storage-cleanup") &&
      (!bearer || apiKeys.allows(bearer.key, "server:storage-cleanup"));
    return json(res, 200, { ...dockerCleanupSchedule.publicState(), canConfigure });
  }
  if (path === "/api/server/storage/cleanup-schedule" && req.method === "POST") {
    if (!applyMutationRateLimit(req, res, "server.storage.cleanup-schedule")) return;
    const body = await readJson(req);
    if (typeof body.enabled !== "boolean") return json(res, 400, { error: "Enabled must be a boolean." });
    if (body.enabled && body.confirmation !== "ENABLE AUTOMATIC DOCKER CLEANUP") {
      return json(res, 400, { error: "Confirm automatic Docker cleanup before enabling it." });
    }
    const state = dockerCleanupSchedule.setEnabled(body.enabled);
    audit(config, req, "server.storage.cleanup-schedule", { enabled: state.enabled });
    return json(res, 200, { ...state, canConfigure: true });
  }
  if (path === "/api/server/network-bind/fix" && req.method === "POST") return task(req, res, "server", "networkBindFix", {});
  if (path === "/api/server/storage/cleanup-images" && req.method === "POST") {
    return confirmedTask(req, res, "storage", "storageCleanupImages", {}, "CLEAN UNUSED DOCKER IMAGES");
  }
  if (path === "/api/server/storage/cleanup-build-cache" && req.method === "POST") {
    return confirmedTask(req, res, "storage", "storageCleanupBuildCache", {}, "CLEAN DOCKER BUILD CACHE");
  }
  if (path === "/api/server/start" && req.method === "POST") return task(req, res, "server", "start", {});
  if (path === "/api/server/stop" && req.method === "POST") return task(req, res, "server", "stop", {});
  if (path === "/api/server/restart" && req.method === "POST") return task(req, res, "server", "restartAll", {});
  if (path === "/api/server/restart-service" && req.method === "POST") {
    const body = await readJson(req);
    return task(req, res, "server", "restartService", { service: body.service });
  }
  if (path === "/api/server/funcom-token" && req.method === "POST") return saveServerFuncomToken(req, res);
  if (path === "/api/server/funcom-token/check") return funcomTokenCheckRoute(req, res, url);
  if (path === "/api/server/title" && req.method === "POST") {
    const body = await readJson(req);
    return task(req, res, "server", "serverTitle", { title: body.title });
  }
  if (path === "/api/server/private-network" && ["GET", "POST"].includes(req.method)) {
    const headers = { "cache-control": "private, no-store" };
    if (!privateNetworkAllowed(config, session, bearer)) {
      return json(res, 403, { error: "Sign in as the Console owner to manage the private network." }, headers);
    }
    if (req.method === "POST" && !applyMutationRateLimit(req, res, "server.private-network")) return;
    const body = req.method === "POST" ? await readJsonBody(req, 4096) : undefined;
    const action = req.method === "POST" ? body?.action ?? null : undefined;
    if ((action === "remove-device" || body?.apiToken !== undefined) && !secureTokenOrigin(req.headers.origin)) {
      return json(res, 400, { error: "Automatic account removal requires HTTPS. Remove locally and finish in Tailscale." }, headers);
    }
    // The action only: the body can carry a Tailscale API token.
    if (req.method === "POST") audit(config, req, "server.private-network", { action: typeof action === "string" ? action : null });
    const result = await privateNetwork(action, body ?? {});
    return json(res, result.status, result.value ?? { error: result.error }, headers);
  }
  if (path === "/api/server/local-ips" && req.method === "GET") {
    return json(res, 200, await serverLocalIps());
  }
  if (path === "/api/server/config" && req.method === "POST") {
    const body = await readJson(req);
    const payload = {};
    if (body.title !== undefined) payload.title = body.title;
    if (body.mode !== undefined) payload.mode = body.mode;
    if (body.localIp !== undefined) {
      // Choosing the advertised address is a server IP change: the credential
      // action, on top of the config action this route asks for.
      if (!requireAction(req, res, "server:write-credentials")) return;
      if (body.mode !== "local" || typeof body.localIp !== "string" ||
          (body.localIp !== "auto" && !isIPv4(body.localIp))) {
        return json(res, 400, { error: "Select Automatic or a local IPv4 address in Local mode." });
      }
      if (body.localIp !== "auto" && !(await serverLocalIps()).addresses.some(item => item.address === body.localIp)) {
        return json(res, 400, { error: "Selected Local IP is unavailable. Refresh the list and choose an active address." });
      }
      payload.localIp = body.localIp;
    }
    return task(req, res, "server", "serverConfig", payload);
  }
  if (path === "/api/server/restart-queue/cancel" && req.method === "POST") return restartQueueCancelRoute(req, res);
  if (path === "/api/server/restart-queue/restart-now" && req.method === "POST") return restartQueueRestartNowRoute(req, res);
  if (path === "/api/server/restart-queue" && req.method === "POST") return restartQueueSaveRoute(req, res);
  if (path === "/api/server/restart-queue") return restartQueueStatusRoute(req, res, url);
  if (path === "/api/server/restart-schedule" && req.method === "POST") return restartScheduleRoute(req, res);
  if (path === "/api/server/restart-schedule") return safeCommandJson(res, "restartScheduleStatus");
  if (path === "/api/server/ip-change-restart" && req.method === "POST") return ipChangeRestartRoute(req, res);
  if (path === "/api/server/ip-change-restart/check" && req.method === "POST") return task(req, res, "server", "ipChangeRestartCheckNow", {});
  if (path === "/api/server/ip-change-restart") return safeCommandJson(res, "ipChangeRestartStatus");
  if (path === "/api/server/shutdown-protection" && req.method === "POST") return shutdownProtectionRoute(req, res);
  if (path === "/api/server/shutdown-protection/remove" && req.method === "POST") return task(req, res, "server", "shutdownProtectionRemove", {});
  if (path === "/api/server/shutdown-protection") return safeCommandJson(res, "shutdownProtectionStatus");

  if (path === "/api/logs/services") return json(res, 200, { services: await discoverServices(config) });
  if (path.startsWith("/api/logs/")) return logsRoute(req, res, path);

  if (path === "/api/updates/check-game" && req.method === "POST") {
    const body = await readJson(req);
    // `fresh` bypasses the dedupe cache and spawns a real subprocess every
    // call. updates:check is reachable at READ level, so an API key could hold
    // it -- keys are pinned to the cached path, leaving the forced refresh to
    // the browser session that is actually sitting in front of the console.
    const fresh = body.fresh === true && !req.authSession?.apiKeyId;
    // Repair is a service-changing operation, permitted only to an interactive
    // session with update repair authority. Cached/background checks never repair.
    const repairDns = fresh && evaluate(req.authSession, "updates:fix");
    return task(req, res, "updates", "updateCheck", { fresh, repairDns });
  }
  if (path === "/api/updates/apply-game" && req.method === "POST") return task(req, res, "updates", "updateApply", {});
  if (path === "/api/updates/fix-steamcmd" && req.method === "POST") return task(req, res, "updates", "updateFixSteamcmd", {});
  if (path === "/api/updates/install-assets" && req.method === "POST") return task(req, res, "updates", "updateInstallAssets", {});
  if (path === "/api/console/reload" && req.method === "POST") return task(req, res, "console", "consoleReload", {});
  if (path === "/api/updates/check-stack" && req.method === "POST") return task(req, res, "updates", "selfUpdateCheck", {});
  if (path === "/api/updates/apply-stack" && req.method === "POST") return task(req, res, "updates", "selfUpdateApply", {});
  if (path === "/api/updates/qa/status") {
    try { return json(res, 200, await qaUpdates.status(req.authSession.id, { refresh: url.searchParams.get("refresh") === "1" })); }
    catch (error) { return json(res, error?.statusCode || 502, { error: redact(error?.message || "QA authorization could not be checked."), ...publicMark(error) }); }
  }
  if (path === "/api/updates/qa/login" && req.method === "POST") {
    try {
      const result = await qaUpdates.start(req.authSession.id);
      audit(config, req, "updates.qa-login-started", { requestId: result.requestId });
      return json(res, 200, result);
    } catch (error) { return json(res, error?.statusCode || 502, { error: redact(error?.message || "QA authorization could not be started."), ...publicMark(error) }); }
  }
  if (path === "/api/updates/qa/logout" && req.method === "POST") {
    await qaUpdates.logout(req.authSession.id);
    audit(config, req, "updates.qa-logout");
    return json(res, 200, { ok: true });
  }
  if (path === "/api/updates/qa/build") {
    try { return json(res, 200, await qaUpdates.build(req.authSession.id)); }
    catch (error) { return json(res, error?.statusCode || 502, { error: redact(error?.message || "The latest QA build could not be checked."), ...publicMark(error) }); }
  }
  if (path === "/api/updates/qa/apply" && req.method === "POST") {
    try {
      const build = await qaUpdates.build(req.authSession.id);
      if (!build.ready) return json(res, 409, { error: build.reason || "The latest QA build has not passed all checks." });
      if (!build.updateAvailable) return json(res, 409, { error: "This Console already has the latest QA build." });
      audit(config, req, "updates.qa-apply", { commitSha: build.sha });
      return task(req, res, "updates", "selfUpdateQaApply", { sha: build.sha });
    } catch (error) { return json(res, error?.statusCode || 502, { error: redact(error?.message || "The QA build could not be applied."), ...publicMark(error) }); }
  }
  if (path === "/api/updates/qa/reinstall-release" && req.method === "POST") {
    try {
      await qaUpdates.requireAuthorized(req.authSession.id);
      audit(config, req, "updates.qa-reinstall-release");
      return task(req, res, "updates", "selfUpdateApply", {});
    } catch (error) { return json(res, error?.statusCode || 502, { error: redact(error?.message || "The public release could not be reinstalled."), ...publicMark(error) }); }
  }
  if (path === "/api/updates/stack-progress") {
    try {
      const taskStartedAt = url.searchParams.get("startedAt");
      const runId = url.searchParams.get("runId");
      const options = { taskStartedAt, consoleStartedAt: CONSOLE_PROCESS_STARTED_AT };
      let progress = readSelfUpdateStatus(config.repoRoot, runId, options);
      if (progress.state === "running" && progress.stage !== "launching" && !(await tasks.isSelfUpdateHelperActive())) {
        // Read again after checking Docker. The helper may have written its
        // final status and exited while this request was in progress.
        progress = readSelfUpdateStatus(config.repoRoot, runId, { ...options, helperActive: false });
      }
      const taskStartedAtMs = Date.parse(String(taskStartedAt || progress.startedAt || ""));
      return json(res, 200, {
        ...progress,
        consoleStartedAt: new Date(CONSOLE_PROCESS_STARTED_AT).toISOString(),
        consoleReplaced: Number.isFinite(taskStartedAtMs) && CONSOLE_PROCESS_STARTED_AT > taskStartedAtMs + 1000
      });
    } catch (error) {
      return json(res, error?.code === "INVALID_RUN_ID" ? 400 : 500, { error: redact(error?.message || "Could not read console update status.") });
    }
  }
  if (path === "/api/updates/auto-game" && req.method === "POST") return autoGameUpdateRoute(req, res);
  if (path === "/api/updates/auto-game") return safeCommandJson(res, "updateAutoStatus");
  if (path === "/api/updates/repair-runtime" && req.method === "POST") return task(req, res, "updates", "readiness", {});

  if (path === "/api/backups") return backupsListRoute(res);
  if (path === "/api/backups/system" && req.method === "GET") return json(res, 200, { rows: listSystemBackups(config) });
  if (path === "/api/backups/system/create" && req.method === "POST") return systemBackupCreateRoute(req, res);
  if (path === "/api/backups/system/import" && req.method === "POST") return systemBackupImportRoute(req, res);
  if (path === "/api/backups/transfer/defaults" && req.method === "GET") return json(res, 200, { source: transferSourceDefaults() });
  if (path === "/api/backups/transfer/analyze" && req.method === "POST") return serverTransferAnalyzeRoute(req, res);
  if (path === "/api/backups/transfer/apply" && req.method === "POST") return serverTransferApplyRoute(req, res);
  // Ahead of the "/api/backups/system/{name}" DELETE below, which would read
  // "passphrase" as an archive name.
  if (path === "/api/backups/system/auto" && req.method === "GET") return systemBackupAutoStatusRoute(res);
  if (path === "/api/backups/system/auto" && req.method === "POST") return systemBackupAutoRoute(req, res);
  if (path === "/api/backups/system/passphrase" && req.method === "PUT") return systemBackupPassphraseSaveRoute(req, res);
  if (path === "/api/backups/system/passphrase" && req.method === "DELETE") return systemBackupPassphraseRemoveRoute(req, res);
  if (path.match(/^\/api\/backups\/system\/[^/]+\/download$/) && req.method === "GET") {
    return sendSystemBackupArchive(req, res, decodeURIComponent(path.split("/").at(-2)));
  }
  if (path === "/api/backups/system/delete-all" && req.method === "POST") {
    if (!applyMutationRateLimit(req, res, "backups.system.delete")) return;
    return task(req, res, "backup", "backupSystemDeleteAll", {});
  }
  if (path === "/api/backups/system/delete-selected" && req.method === "POST") {
    const body = await readJson(req);
    const backups = Array.isArray(body.backups) ? body.backups : [];
    // Checked against the system-archive shape before the permissive
    // validateBackupName in runner.js ever sees them.
    if (!backups.length || !backups.every((name) => validSystemArchiveName(name))) {
      return json(res, 400, { error: "Select one or more system backups to delete." });
    }
    return task(req, res, "backup", "backupSystemDeleteSelected", { backups });
  }
  if (path.match(/^\/api\/backups\/system\/[^/]+\/restore$/) && req.method === "POST") {
    return systemBackupRestoreRoute(req, res, decodeURIComponent(path.split("/").at(-2)));
  }
  if (path.match(/^\/api\/backups\/system\/[^/]+$/) && req.method === "DELETE") {
    const backup = decodeURIComponent(path.split("/").pop());
    if (!validSystemArchiveName(backup)) return json(res, 400, { error: "Invalid system backup name." });
    return task(req, res, "backup", "backupSystemDelete", { backup });
  }
  if (path === "/api/backups/auto" && req.method === "POST") return autoBackupRoute(req, res);
  if (path === "/api/backups/import-external" && req.method === "POST") return externalBackupImportRoute(req, res);
  if (path === "/api/backups/auto") return backupAutoStatusRoute(res);
  if (path === "/api/backups/create" && req.method === "POST") return task(req, res, "backup", "backupCreate", {});
  if (path === "/api/backups/delete-all" && req.method === "POST") return task(req, res, "backup", "backupDeleteAll", {});
  if (path === "/api/backups/delete-selected" && req.method === "POST") {
    const body = await readJson(req);
    return task(req, res, "backup", "backupDeleteSelected", { backups: body.backups });
  }
  if (path === "/api/backups/restore" && req.method === "POST") {
    const body = await readJson(req);
    if (body?.confirmRestore !== true) {
      return json(res, 400, { error: "Confirm the database replacement before restoring a backup." });
    }
    return task(req, res, "backup", "backupRestore", { backup: body.backup, identityMode: body.identityMode });
  }
  if (path.match(/^\/api\/backups\/[^/]+\/download$/) && req.method === "GET") {
    const backup = decodeURIComponent(path.split("/").at(-2));
    return backupDownloadRoute(req, res, backup);
  }
  // The system exclusion has to cover the collection path itself, not just what
  // is under it: "/api/backups/system" with no trailing segment slipped through
  // and dispatched as a database-backup delete named "system", authorized under
  // backups:delete rather than backups:delete-system.
  if (path.startsWith("/api/backups/") && path !== "/api/backups/system" && !path.startsWith("/api/backups/system/") && req.method === "DELETE") {
    const backup = decodeURIComponent(path.split("/").pop());
    return task(req, res, "backup", "backupDelete", { backup });
  }
  if (path === "/api/database/status") return dbJson(res, () => duneDb.dbStatus(db));
  if (path === "/api/database/schemas") return dbJson(res, () => duneDb.listSchemas(db));
  if (path === "/api/database/routines") return dbJson(res, () => duneDb.listRoutines(db, url.searchParams.get("schema") || "dune", url.searchParams.get("q") || ""));
  if (path.match(/^\/api\/database\/routines\/[^/]+$/)) return dbJson(res, () => duneDb.routineDefinition(db, decodeURIComponent(path.split("/").pop())));
  if (path === "/api/database/tables") return dbJson(res, () => duneDb.listTables(db, url.searchParams.get("schema") || "dune", { approximate: url.searchParams.get("approximate") === "1" }));
  if (path.match(/^\/api\/database\/tables\/[^/]+\/[^/]+\/columns$/)) return databaseTableRoute(req, res, path, "columns", url);
  if (path.match(/^\/api\/database\/tables\/[^/]+\/[^/]+\/preview$/)) return databaseTableRoute(req, res, path, "preview", url);
  if (path.match(/^\/api\/database\/tables\/[^/]+\/[^/]+\/count$/)) return databaseTableRoute(req, res, path, "count", url);
  if (path.match(/^\/api\/database\/tables\/[^/]+\/[^/]+\/row$/) && req.method === "PATCH") return databaseRowUpdate(req, res, path);
  if (path === "/api/database/search") return dbJson(res, () => duneDb.searchDatabase(db, url.searchParams.get("q") || url.searchParams.get("term") || ""));
  if (path.startsWith("/api/database/table/")) return dbJson(res, () => {
    const [schema, table] = decodeURIComponent(path.split("/").pop()).split(".");
    return duneDb.tablePreview(db, schema, table, url.searchParams.get("limit") || 50, url.searchParams.get("offset") || 0);
  });
  if (path === "/api/database/query" && req.method === "POST") return databaseQuery(req, res);
  if (path === "/api/database/export" && req.method === "POST") return databaseExport(req, res);
  if (path === "/api/database/password" && req.method === "POST") return databasePasswordRoute(req, res);
  if (path === "/api/settings/admin-password" && req.method === "POST") return adminPasswordRoute(req, res);
  // Sits BELOW the central policy gate so the settings:regenerate-recovery-codes
  // action is enforced, and below the enrollment-scope allowlist guard so a
  // restricted setup session cannot mint a fresh code set and stop there without
  // completing re-enrollment. The handler also calls requireAuth itself,
  // so this placement is defence in depth rather than the only guard.
  if (path === "/api/auth/2fa/recovery-codes/regenerate" && req.method === "POST") return recoveryCodesRegenerateRoute(req, res);
  // Same placement reasoning as recovery-codes/regenerate immediately above:
  // below the central policy gate (settings:enable-totp / settings:disable-totp,
  // both owner-only) and below the enrollment-scope allowlist guard.
  if (path === "/api/auth/2fa/enable" && req.method === "POST") return totpEnableRoute(req, res);
  if (path === "/api/auth/2fa/disable" && req.method === "POST") return totpDisableRoute(req, res);
  // settings:disable-discord-oauth / :enable- / :forget-, all under the
  // settings:* CROWN_JEWEL_DENY_ACTIONS wildcard -- owner-only, same as every
  // other route on this list.
  if (path === "/api/settings/discord-oauth/disable" && req.method === "POST") return discordOAuthDisableRoute(req, res);
  if (path === "/api/settings/discord-oauth/enable" && req.method === "POST") return discordOAuthEnableRoute(req, res);
  if (path === "/api/settings/discord-oauth/forget" && req.method === "POST") return discordOAuthForgetRoute(req, res);
  if (path === "/api/settings/web-port" && req.method === "POST") return webPortRoute(req, res);
  if (path === "/api/settings/iam/policies" && req.method === "GET") {
    // The Access Control editor needs the action catalog, not just the policy
    // documents: `actionMap` (route -> IAM action), `allActions` (the
    // complete vocabulary) and `namespaces`. Returning only { policies }
    // crashed the tab on load.
    //
    // `actions` is the action-name vocabulary (same as allActions), not
    // route keys -- pinned by policyActionValidation.test.js's "the policies
    // endpoint hands back the vocabulary" test. The editor itself doesn't
    // read `actions` either way (it reads allActions/actionMap; see
    // IamPolicyEditor.tsx).
    return json(res, 200, {
      policies: getAllPolicies(),
      actions: [...allKnownActions()].sort(),
      actionMap: ROUTE_ACTIONS,
      // The COMPLETE IAM action vocabulary, including parameterized-route
      // actions (players:moderate/teleport, bases:delete, vehicles:delete-item)
      // that live only in the regex/pattern tables and have no literal
      // ROUTE_ACTIONS key. The action-centric editor iterates this so those
      // actions get a real checkbox instead of being editable only via raw JSON.
      allActions: [...allKnownActions()].sort(),
      namespaces: NAMESPACES
    });
  }
  if (path === "/api/settings/iam/policy" && req.method === "PUT") {
    const body = await readJson(req);
    const result = setPolicies(body, config.repoRoot);
    // An unreadable stored file is a server-side fault, not a bad request.
    if (!result.ok) return json(res, result.code === POLICY_STORE_UNREADABLE ? 503 : 400, result);
    audit(config, req, "iam.policy-set", { tiers: Object.keys(body) });
    return json(res, 200, result);
  }
  if (path === "/api/settings/api-keys/catalog" && req.method === "GET") {
    return json(res, 200, { namespaces: scopeCatalog() });
  }
  if (path === "/api/settings/api-keys" && req.method === "GET") {
    return json(res, 200, { keys: apiKeys.list() });
  }
  if (path === "/api/settings/api-keys" && req.method === "POST") return apiKeyCreateRoute(req, res);
  if (path === "/api/realtime/healthz" && req.method === "GET") return realtimeRoute(res, () => realtime.health());
  if (path === "/api/realtime/objects" && req.method === "GET") return realtimeRoute(res, () => realtime.objects({ allowPlayers: principalMay(req, "players:read") }));
  if (path === "/api/realtime/stream" && req.method === "GET") return realtimeStreamRoute(req, res);
  if (path === "/api/settings/realtime-agent" && req.method === "GET") return realtimeAgentRoute(res, () => realtimeAgent.status());
  if (path === "/api/settings/realtime-agent" && req.method === "POST") return realtimeAgentToggleRoute(req, res);
  if (path === "/api/settings/encrypted-api" && req.method === "GET") return encryptedApiRoute(res, () => encryptedApi.status());
  if (path === "/api/settings/console-https") {
    // Public exposure is always an owner decision, even with customized IAM.
    if (session.tier !== "owner" || bearer) return json(res, 403, { error: "Only the Console owner can manage HTTPS connections." });
    if (req.method === "GET") return json(res, 200, await consoleHttps.status(), { "cache-control": "no-store" });
    if (req.method === "POST") {
      const body = await readJson(req);
      if (body.action === "start") {
        const result = consoleHttps.start(body);
        audit(config, req, "settings.console-https-start", { provider: body.provider });
        return json(res, 202, result, { "cache-control": "no-store" });
      }
      if (body.action === "stop") {
        await consoleHttps.stop();
        audit(config, req, "settings.console-https-stop", {});
        return json(res, 200, { ok: true });
      }
      if (body.action === "detect") return json(res, 200, { providers: await consoleHttps.discover(true) });
      return json(res, 400, { error: "Choose Start, Stop, or Check again." });
    }
  }
  if (path === "/api/settings/console-access/confirm" && req.method === "POST") {
    const body = await readJson(req);
    try {
      const result = consoleAccess.confirm(body, remoteIpOf(req));
      config.allowedIps = consoleAccess.activeIps();
      audit(config, req, "settings.console-access-confirm", { activeCount: result.activeCount });
      return json(res, 200, result);
    } catch (error) {
      return json(res, 409, { error: error.message });
    }
  }
  if (path === "/api/settings/encrypted-api" && req.method === "POST") return encryptedApiToggleRoute(req, res);
  if (path.startsWith("/api/settings/api-keys/")) return apiKeyItemRoute(req, res, path);
  if (path === "/api/settings/iam/policy/test" && req.method === "POST") {
    const body = await readJson(req);
    const testAction = String(body?.action || "").trim();
    const testTier = String(body?.tier || "").trim();
    if (!testAction || !testTier) return json(res, 400, { error: "Both action and tier are required." });
    // `known` separates "denied" from "not a thing". A misspelled action
    // returns allowed:false, which reads as "my Deny works" -- the most
    // misleading answer this endpoint can give, since a misspelled Deny is
    // exactly what an operator comes here to check.
    return json(res, 200, {
      action: testAction,
      tier: testTier,
      allowed: evaluate({ tier: testTier }, testAction),
      known: allKnownActions().has(testAction)
    });
  }

  if (path === "/api/chat/history" && req.method === "GET") {
    await chatHistory.refreshNames();
    return json(res, 200, { ...chatHistory.read(Object.fromEntries(url.searchParams)),
      canConfigure: evaluate(session, "chat:configure") && (!bearer || apiKeys.allows(bearer.key, "chat:configure")) });
  }
  if (path === "/api/chat/settings" && req.method === "POST") {
    const result = await chatHistory.save(await readJson(req));
    audit(config, req, "chat.settings", result.settings);
    return json(res, 200, result);
  }
  if (path === "/api/chat/history" && req.method === "DELETE") {
    const result = await chatHistory.clear();
    audit(config, req, "chat.history-cleared");
    return json(res, 200, result);
  }
  if (path === "/api/players/combat" && req.method === "GET") {
    const controllerId = combatScope(url.searchParams.get("controllerId"));
    return dbJson(res, () => combatHistory.read({ controllerId,
      leaderboardLimit: url.searchParams.get("leaderboardLimit"), killsLimit: url.searchParams.get("killsLimit") }));
  }
  if (path === "/api/players/list-settings" && req.method === "GET") {
    return json(res, 200, {
      ...playerListSettingsView(config.repoRoot),
      ...await combatAvailability.read(),
      canConfigure: evaluate(session, "players:configure-list")
    });
  }
  if (path === "/api/players/list-settings" && req.method === "POST") {
    const result = savePlayerListSettings(config.repoRoot, await readJson(req));
    audit(config, req, "players.list-settings-updated", { inactiveWeeks: result.settings.inactiveWeeks, source: result.source });
    return json(res, 200, result);
  }
  // Must stay above the /api/players/<id>/... routes further down, which would
  // otherwise capture "deleted-characters" as a player id.
  if (path === "/api/players/deleted-characters") return dbJson(res, () => duneDb.listDeletedCharacterAssets(db));
  if (path === "/api/players" || path === "/api/players/online" || path === "/api/players/search" || path === "/api/guilds") {
    // Own-record scoping for the console's `player` IAM tier:
    // players:read/guilds:read are otherwise tier-wide grants
    // (policy.js's own comment on the `player` tier has said so since it was
    // written) -- an ordinary player must only ever see their own linked
    // character and their own guild here, never the full server roster.
    // owner/admin/moderator sessions get `scope = null`, leaving every
    // listPlayers()/listGuilds() call below unfiltered, identical to before.
    const scope = session.tier === "player" ? await resolveOwnPlayerScope(session.userId) : null;
    if (scope && !scope.linked) {
      const notLinked = { notLinked: true, reason: PLAYER_LINK_INSTRUCTIONS.reason, linkInstructions: PLAYER_LINK_INSTRUCTIONS };
      if (path === "/api/guilds") return json(res, 200, { capabilities: { guilds: true, guildMembers: true }, totalCount: 0, totalGuilds: 0, rows: [], ...notLinked });
      return json(res, 200, { capabilities: { players: true }, totalCount: 0, totalPlayers: 0, rows: [], ...notLinked });
    }
    const onlyPlayerControllerId = scope ? scope.playerControllerId : null;

    if (path === "/api/players") return dbJson(res, () => duneDb.listPlayers(db, {
      includeShortFlsIds: true,
      q: url.searchParams.get("q") || "",
      page: url.searchParams.get("page") || 0,
      pageSize: url.searchParams.get("pageSize") || 50,
      status: url.searchParams.get("status") || "all",
      sortColumn: url.searchParams.get("sortColumn") || "character_name",
      sortDirection: url.searchParams.get("sortDirection") || "asc",
      inactiveWeeks: url.searchParams.get("recentOnly") === "1" ? resolvePlayerInactiveWeeks(config.repoRoot) : null,
      bannedFlsIds: bannedFlsIds(config.repoRoot),
      onlyPlayerControllerId
    }), { "cache-control": "no-store" });
    if (path === "/api/players/online") return dbJson(res, () => duneDb.listPlayers(db, {
      includeShortFlsIds: true,
      status: "online",
      page: url.searchParams.get("page") || 0,
      pageSize: url.searchParams.get("pageSize") || 200,
      bannedFlsIds: bannedFlsIds(config.repoRoot),
      onlyPlayerControllerId
    }), { "cache-control": "no-store" });
    if (path === "/api/players/search") return dbJson(res, () => duneDb.listPlayers(db, { q: url.searchParams.get("q") || "", includeShortFlsIds: true, bannedFlsIds: bannedFlsIds(config.repoRoot), onlyPlayerControllerId }), { "cache-control": "no-store" });
    // path === "/api/guilds" -- a linked player with no guild isn't a "go link
    // your character" problem, so it gets its own distinct message rather than
    // being folded into the notLinked case above.
    if (scope && !scope.guildId) {
      return json(res, 200, { capabilities: { guilds: true, guildMembers: true }, totalCount: 0, totalGuilds: 0, rows: [], notInGuild: true, reason: "You're linked, but your character isn't currently in a guild." });
    }
    return dbJson(res, () => duneDb.listGuilds(db, {
      q: url.searchParams.get("q") || "",
      page: url.searchParams.get("page") || 0,
      pageSize: url.searchParams.get("pageSize") || 50,
      sortColumn: url.searchParams.get("sortColumn") || "guild_name",
      sortDirection: url.searchParams.get("sortDirection") || "asc",
      onlyGuildId: scope ? scope.guildId : null
    }));
  }
  // Server-wide and party-revealing: a `player`-tier session never reaches these
  // (playerMayCall's allowlist in playerScope.js is deny-by-default and does not
  // list the dungeons routes), so no own-record scoping is needed here.
  if (path === "/api/dungeons/runs" && req.method === "GET") return dbJson(res, () => duneDb.listDungeonRuns(db, {
    page: url.searchParams.get("page") || 0,
    pageSize: url.searchParams.get("pageSize") || 50,
    dungeonId: url.searchParams.get("dungeonId") || "",
    difficulty: url.searchParams.get("difficulty") ?? "",
    playerId: url.searchParams.get("playerId") ?? ""
  }));
  if (path === "/api/dungeons/leaderboard" && req.method === "GET") return dbJson(res, () => duneDb.dungeonLeaderboard(db, {
    dungeonId: url.searchParams.get("dungeonId") || "",
    difficulty: url.searchParams.get("difficulty") ?? "",
    playerId: url.searchParams.get("playerId") ?? ""
  }));
  if (path.match(/^\/api\/guilds\/[^/]+\/members\/[^/]+\/promote$/) && req.method === "POST") return guildPromoteRoute(req, res, path);
  if (path.match(/^\/api\/guilds\/[^/]+\/members\/[^/]+\/demote$/) && req.method === "POST") return guildDemoteRoute(req, res, path);
  if (path.match(/^\/api\/guilds\/[^/]+\/members$/) && req.method === "POST") return guildAddMemberRoute(req, res, path);
  if (path.match(/^\/api\/guilds\/[^/]+\/members\/[^/]+$/) && req.method === "DELETE") return guildRemoveMemberRoute(req, res, path);
  if (path.match(/^\/api\/guilds\/[^/]+$/) && req.method === "DELETE") return guildDisbandRoute(req, res, path);
  if (path.match(/^\/api\/guilds\/[^/]+\/members$/)) {
    const guildId = decodeURIComponent(path.split("/")[3]);
    // Same own-guild scoping as GET /api/guilds above, applied to the
    // by-id roster route -- a `player`-tier session must not be able to
    // bypass the list scoping by requesting an arbitrary guild id directly.
    if (session.tier === "player") {
      const scope = await resolveOwnPlayerScope(session.userId);
      if (!scope.linked) return json(res, 200, { capabilities: { guildMembers: true }, rows: [], notLinked: true, reason: PLAYER_LINK_INSTRUCTIONS.reason, linkInstructions: PLAYER_LINK_INSTRUCTIONS });
      if (!scope.guildId || scope.guildId !== guildId) return json(res, 403, { error: "You can only view your own guild's roster." });
    }
    return dbJson(res, async () => guildRosterForSession(session, await duneDb.guildMembers(db, guildId)));
  }
  if (session.tier === "player" && (path === "/api/bases" || path === "/api/vehicles" || path === "/api/storage")) return playerOwnedAssetsRoute(res, session, path, url);
  if (path === "/api/bases") return dbJson(res, () => duneDb.listBases(db, {
    ...resultErrorText(session),
    q: url.searchParams.get("q") || "",
    page: url.searchParams.get("page") || 0,
    pageSize: url.searchParams.get("pageSize") || 50,
    sortColumn: url.searchParams.get("sortColumn") || "name",
    sortDirection: url.searchParams.get("sortDirection") || "asc"
  }));
  if (path === "/api/bases/pending-refills") return pendingGeneratorRefillsRoute(res);
  if (path === "/api/bases/auto-refill") return basesAutoRefillStateRoute(res);
  if (path === "/api/bases/auto-refill/settings" && req.method === "GET") return basesAutoRefillSettingsRoute(res);
  if (path === "/api/bases/auto-refill/settings" && req.method === "POST") return basesAutoRefillSettingsSaveRoute(req, res);
  if (path === "/api/bases/pending-water-refills") return pendingWaterRefillsRoute(res);
  if (path === "/api/bases/auto-refill-water") return basesAutoRefillWaterStateRoute(res);
  if (path === "/api/bases/pending-deletes") return pendingBaseDeletesRoute(res);
  if (path === "/api/bases/pending-child-access") return pendingChildAccessRoute(res);
  if (path.match(/^\/api\/bases\/[^/]+\/export$/) && req.method === "GET") return baseBlueprintDownloadRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/export-backup$/) && req.method === "GET") return liveBaseBackupExportRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/refill-generators$/) && req.method === "POST") return baseRefillGeneratorsRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/queued-refill$/) && req.method === "DELETE") return baseCancelQueuedRefillRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/auto-refill$/) && req.method === "POST") return baseAutoRefillToggleRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/water$/) && req.method === "GET") return baseWaterRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/water-cargo\/[^/]+$/) && req.method === "POST") return waterCargoMutationRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/inventory$/) && req.method === "GET") return baseInventoryRoute(res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/appearance$/) && req.method === "GET") return appearanceRoute(req, res, path, "base");
  if (path.match(/^\/api\/bases\/[^/]+\/containers\/[^/]+$/) && req.method === "GET") return baseContainerSlotsRoute(res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/containers\/[^/]+\/items\/[^/]+$/) && req.method === "DELETE") return baseContainerItemDeleteRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/containers\/[^/]+\/items$/) && req.method === "POST") return baseContainerItemAddRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/containers\/[^/]+\/items$/) && req.method === "DELETE") return baseContainerItemsDeleteRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/containers\/[^/]+\/all-items$/) && req.method === "DELETE") return baseContainerAllItemsDeleteRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/containers\/[^/]+\/give-item$/) && req.method === "POST") return baseContainerGiveItemRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/containers\/[^/]+\/give-items$/) && req.method === "POST") return baseContainerGiveItemsRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/containers\/[^/]+\/fill-item$/) && req.method === "POST") return baseContainerFillItemRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/refill-water$/) && req.method === "POST") return baseRefillWaterRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/queued-water-refill$/) && req.method === "DELETE") return baseCancelQueuedWaterRefillRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/auto-refill-water$/) && req.method === "POST") return baseAutoRefillWaterToggleRoute(req, res, path);
  if (path === "/api/bases/permission-candidates") return basePermissionCandidatesRoute(res, url);
  if (path.match(/^\/api\/bases\/[^/]+\/land-claim$/) && req.method === "GET") return baseLandClaimRoute(res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/land-claim$/) && req.method === "PUT") return baseUpdateLandClaimRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/permissions$/) && req.method === "GET") return basePermissionsRoute(res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/permissions$/) && req.method === "PUT") return baseSetPermissionsRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/child-access$/) && req.method === "GET") return baseChildAccessRoute(res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/child-access$/) && req.method === "POST") return baseSetChildAccessRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/queued-child-access$/) && req.method === "DELETE") return baseCancelQueuedChildAccessRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/system-custodian$/) && req.method === "POST") return baseSystemCustodianRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+\/queued-delete$/) && req.method === "DELETE") return baseCancelQueuedDeleteRoute(req, res, path);
  if (path.match(/^\/api\/bases\/[^/]+$/) && req.method === "DELETE") return baseDeleteRoute(req, res, path);
  if (path === "/api/vehicles") return dbJson(res, () => duneDb.listVehicles(db, {
    ...resultErrorText(session),
    q: url.searchParams.get("q") || "",
    page: url.searchParams.get("page") || 0,
    pageSize: url.searchParams.get("pageSize") || 50,
    sortColumn: url.searchParams.get("sortColumn") || "name",
    sortDirection: url.searchParams.get("sortDirection") || "asc",
    status: url.searchParams.get("status") || "all",
    canEditAugments: principalMay(req, "vehicles:augment")
  }));
  if (path === "/api/vehicles/pending-deletes") return pendingVehicleDeletesRoute(res);
  if (path === "/api/vehicles/permission-candidates") return vehiclePermissionCandidatesRoute(res, url);
  if (path.match(/^\/api\/vehicles\/[^/]+\/permissions$/) && req.method === "GET") return vehiclePermissionsRoute(res, path);
  if (path.match(/^\/api\/vehicles\/[^/]+\/permissions$/) && req.method === "PUT") return vehicleSetPermissionsRoute(req, res, path);
  if (path.match(/^\/api\/vehicles\/[^/]+\/modules\/[^/]+\/augments$/) && req.method === "PUT") return vehiclePsuAugmentRoute(req, res, path);
  if (path.match(/^\/api\/vehicles\/[^/]+\/system-custodian$/) && req.method === "POST") return vehicleSystemCustodianRoute(req, res, path);
  if (path.match(/^\/api\/vehicles\/[^/]+\/storage$/) && req.method === "GET") return vehicleStorageRoute(res, path);
  if (path.match(/^\/api\/vehicles\/[^/]+\/appearance$/) && req.method === "GET") return appearanceRoute(req, res, path, "vehicle");
  if (path.match(/^\/api\/vehicles\/[^/]+\/storage\/items\/[^/]+$/) && req.method === "DELETE") return vehicleStorageItemDeleteRoute(req, res, path);
  if (path.match(/^\/api\/vehicles\/[^/]+\/storage\/items$/) && req.method === "DELETE") return vehicleStorageItemsDeleteRoute(req, res, path);
  if (path.match(/^\/api\/vehicles\/[^/]+\/storage\/all-items$/) && req.method === "DELETE") return vehicleStorageAllItemsDeleteRoute(req, res, path);
  if (path.match(/^\/api\/vehicles\/[^/]+\/queued-delete$/) && req.method === "DELETE") return vehicleCancelQueuedDeleteRoute(req, res, path);
  if (path.match(/^\/api\/vehicles\/[^/]+\/stored$/) && req.method === "DELETE") return vehicleStoredDeleteRoute(req, res, path);
  if (path.match(/^\/api\/vehicles\/[^/]+$/) && req.method === "DELETE") return vehicleDeleteRoute(req, res, path);
  if (path === "/api/admin/items/catalog") return json(res, 200, { rows: listCatalogItems(config.repoRoot, { q: url.searchParams.get("q") || "", limit: url.searchParams.get("limit") || 500 })
    .map(row => ({ ...row, takesGrade: duneDb.itemTakesGrade(row.id || row.itemId) })) });
  if (path === "/api/admin/items/refining") return refiningRecipesRoute(res);
  if (path === "/api/admin/items/search") return commandJson(res, "adminItemSearch", { q: url.searchParams.get("q") || "" });
  if (path === "/api/admin/items") return commandJson(res, url.searchParams.get("category") ? "adminItemListCategory" : "adminItemList", { category: url.searchParams.get("category") || "" });
  if (path === "/api/admin/vehicles/structured") return structuredVehiclesRoute(res);
  if (path === "/api/admin/vehicles") return commandJson(res, url.searchParams.get("q") ? "adminVehicleSearch" : "adminVehicleList", { q: url.searchParams.get("q") || "" });
  if (path === "/api/admin/skill-modules") return commandJson(res, url.searchParams.get("q") ? "adminSkillModulesSearch" : "adminSkillModules", { q: url.searchParams.get("q") || "" });
  if (path === "/api/admin/history") return commandJson(res, "adminHistory");
  if (path === "/api/admin/history/clear" && req.method === "POST") return clearAdminHistoryRoute(req, res);
  if (path === "/api/admin/character-transfer-settings") return characterTransferSettingsRoute(req, res);
  if (path === "/api/admin/message-of-the-day") return messageOfTheDayRoute(req, res);
  if (path === "/api/admin/player-login-messages") return playerLoginMessagesRoute(req, res);
  if (path === "/api/admin/player-announcements") return playerAnnouncementsRoute(req, res);
  if (path === "/api/server-activity" || path === "/api/server-activity/alerts") {
    return serverActivityRoute(req, res, url);
  }
  if (path === "/api/admin/map-chat-schedules") return scheduledMapMessagesRoute(req, res);
  if (path === "/api/admin/landsraad") return landsraadRoute(req, res, "overview");
  if (path === "/api/admin/landsraad/terms") return landsraadRoute(req, res, "terms", url);
  if (path === "/api/admin/landsraad/decrees") return landsraadRoute(req, res, "decrees");
  if (path === "/api/admin/landsraad/task-goal") return landsraadRoute(req, res, "task-goal");
  if (path === "/api/admin/landsraad/term-task-goals") return landsraadRoute(req, res, "term-task-goals");
  if (path === "/api/admin/landsraad/milestone-preset") return landsraadRoute(req, res, "milestone-preset");
  if (path === "/api/admin/landsraad/reward-tier") return landsraadRoute(req, res, "reward-tier");
  if (path === "/api/admin/landsraad/player-contribution") return landsraadRoute(req, res, "player-contribution");
  if (path === "/api/admin/broadcast" && req.method === "POST") return broadcastRoute(req, res);
  if (path === "/api/admin/map-chat" && req.method === "POST") return mapChatRoute(req, res);
  if (path === "/api/admin/broadcast-shutdown" && req.method === "POST") return shutdownBroadcastRoute(req, res);
  if (path === "/api/addons/community") return json(res, 200, await fetchCommunityAddons(undefined, undefined, { refresh: url.searchParams.get("refresh") === "1" }));
  if (path === "/api/addons/installed") return json(res, 200, await installedAddonsRoute());
  if (action === "addons:testing") return addonTestingRoute(req, res, url);
  if (path === "/api/addons/community/install" && req.method === "POST") {
    const body = await readJson(req);
    const result = await installCommunityAddon(config, body.id, { approvedPermissions: body.approvedPermissions || [] });
    audit(config, req, "addons.install", { id: result.addon.id, version: result.addon.version, permissions: result.addon.permissions, approvedPermissions: result.addon.approvedPermissions, ok: true });
    return json(res, 200, result);
  }
  if (path === "/api/addons/community/update" && req.method === "POST") {
    const body = await readJson(req);
    const result = await updateCommunityAddon(config, body.id, { approvedPermissions: body.approvedPermissions || [] });
    audit(config, req, "addons.update", { id: result.addon.id, previousVersion: result.previousVersion, version: result.addon.version, permissions: result.addon.permissions, approvedPermissions: result.addon.approvedPermissions, preservedConfiguration: result.preservedConfiguration, ok: true });
    return json(res, 200, result);
  }
  if (path.match(/^\/api\/addons\/installed\/[^/]+\/enable$/) && req.method === "POST") {
    const id = decodeURIComponent(path.split("/").at(-2));
    await syncInstalledAddonLifecycleFromCommunity();
    const result = setInstalledAddonEnabled(config, id, true);
    audit(config, req, "addons.enable", { id: result.addon.id, version: result.addon.version, ok: true });
    return json(res, 200, result);
  }
  if (path.match(/^\/api\/addons\/installed\/[^/]+\/disable$/) && req.method === "POST") {
    const id = decodeURIComponent(path.split("/").at(-2));
    const result = setInstalledAddonEnabled(config, id, false);
    audit(config, req, "addons.disable", { id: result.addon.id, version: result.addon.version, ok: true });
    return json(res, 200, result);
  }
  if (path.match(/^\/api\/addons\/installed\/[^/]+\/bridge$/) && req.method === "POST") return addonBridgeRoute(req, res, path);
  if (path.match(/^\/api\/addons\/installed\/[^/]+\/content\/.+$/) && req.method === "GET") return addonContentRoute(req, res, path);
  if (path.match(/^\/api\/addons\/installed\/[^/]+$/) && req.method === "DELETE") {
    const id = decodeURIComponent(path.split("/").pop());
    const result = await removeInstalledAddon(config, id, { db });
    audit(config, req, "addons.remove", { id, ok: true });
    return json(res, 200, result);
  }
  if (path.match(/^\/api\/players\/[^/]+\/give-item$/) && req.method === "POST") return giveSingleItemRoute(req, res, path, "adminGiveItem");
  if (path.match(/^\/api\/players\/[^/]+\/give-items$/) && req.method === "POST") return giveItemsRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/give-item-id$/) && req.method === "POST") return giveSingleItemRoute(req, res, path, "adminGiveItemId");
  if (path.match(/^\/api\/players\/[^/]+\/building-unlocks\/grant$/) && req.method === "POST") return buildingUnlockGrantRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/customizations\/grant$/) && req.method === "POST") return customizationGrantRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/add-xp$/) && req.method === "POST") return playerTask(req, res, path, "adminAddXp");
  if (path.match(/^\/api\/players\/[^/]+\/set-skill-points$/) && req.method === "POST") return playerTask(req, res, path, "adminSetSkillPoints");
  if (path.match(/^\/api\/players\/[^/]+\/set-skill-module$/) && req.method === "POST") return playerTask(req, res, path, "adminSetSkillModule");
  if (path.match(/^\/api\/players\/[^/]+\/refill-water$/) && req.method === "POST") return playerTask(req, res, path, "adminRefillWater");
  if (path.match(/^\/api\/players\/[^/]+\/kick$/) && req.method === "POST") return playerTask(req, res, path, "adminKick");
  if (path.match(/^\/api\/players\/[^/]+\/ban$/)) return playerBanRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/repair-login-queue$/) && req.method === "POST") return playerTask(req, res, path, "adminRepairLoginQueue", "REPAIR LOGIN QUEUE");
  if (path === "/api/players/kick-all-online" && req.method === "POST") return confirmedTask(req, res, "admin", "adminKickAllOnline", {}, "KICK ALL ONLINE PLAYERS");
  if (path.match(/^\/api\/players\/[^/]+\/teleport-destinations$/) && req.method === "GET") return dbPlayerRoute(req, res, path, duneDb.playerTeleportDestinations);
  if (path.match(/^\/api\/players\/[^/]+\/teleport$/) && req.method === "POST") return playerTeleportRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/spawn-vehicle$/) && req.method === "POST") return playerTask(req, res, path, "adminSpawnVehicle");
  if (path.match(/^\/api\/players\/[^/]+\/clean-inventory$/) && req.method === "POST") return playerTask(req, res, path, "adminCleanInventory", "CLEAN INVENTORY");
  if (path.match(/^\/api\/players\/[^/]+\/reset-progression$/) && req.method === "POST") return playerTask(req, res, path, "adminResetProgression", "RESET PROGRESSION");
  if (path.match(/^\/api\/players\/[^/]+\/add-currency$/) && req.method === "POST") {
    return playerDbMutation(req, res, path, "players.add-currency", "ADD CURRENCY", async (playerId, body) => {
      const result = await duneDb.addCurrency(db, playerId, body);
      await recordActivityWalletAdjustment(db, result).catch(() => console.warn("Server Activity could not record a wallet adjustment."));
      return result;
    });
  }
  if (path.match(/^\/api\/players\/[^/]+\/add-faction-reputation$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.add-faction-reputation", "ADD FACTION REPUTATION", (playerId, body) => duneDb.addFactionReputation(db, playerId, body, loadJourneyTagsData(config.repoRoot)));
  if (path.match(/^\/api\/players\/[^/]+\/repair-faction-reputation$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.repair-faction-reputation", "REPAIR FACTION REPUTATION", (playerId) => duneDb.repairFactionReputation(db, playerId, loadJourneyTagsData(config.repoRoot)));
  if (path.match(/^\/api\/players\/[^/]+\/repair-third-ability-slot$/) && req.method === "POST") {
    return playerDbMutation(req, res, path, "players.repair-third-ability-slot", "REPAIR THIRD ABILITY SLOT", (playerId) =>
      duneDb.repairThirdAbilitySlot(db, playerId, () =>
        runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "restore-safety" } })));
  }
  if (path.match(/^\/api\/players\/[^/]+\/repair-landsraad-quests$/) && req.method === "POST") return playerLandsraadQuestRepairRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/character-recovery$/) && req.method === "POST") return playerCharacterRecoveryRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/character-recovery$/) && req.method === "GET") return dbPlayerRoute(req, res, path, duneDb.inspectDeletedCharacterRecovery);
  if (path.match(/^\/api\/players\/[^/]+\/faction$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.assign-faction", "CHANGE PLAYER FACTION", (playerId, body) => duneDb.setPlayerFaction(db, playerId, body));
  if (path.match(/^\/api\/players\/[^/]+\/add-intel$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.add-intel", "ADD INTEL", (playerId, body) => duneDb.addIntel(db, playerId, body));
  if (path.match(/^\/api\/players\/[^/]+\/specializations\/add-xp$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.specializations.add-xp", "ADD SPECIALIZATION XP", (playerId, body) => duneDb.addSpecializationXp(db, playerId, body));
  if (path.match(/^\/api\/players\/[^/]+\/specializations\/grant-max$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.specializations.grant-max", "GRANT MAX SPECIALIZATION", (playerId, body) => duneDb.grantMaxSpecialization(db, playerId, body));
  if (path.match(/^\/api\/players\/[^/]+\/specializations\/reset$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.specializations.reset", "RESET SPECIALIZATION", (playerId, body) => duneDb.resetSpecialization(db, playerId, body));
  if (path.match(/^\/api\/players\/[^/]+\/specializations\/keystones\/grant-all$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.specializations.keystones.grant-all", "GRANT ALL KEYSTONES", (playerId) => duneDb.grantAllSpecializationKeystones(db, playerId));
  if (path.match(/^\/api\/players\/[^/]+\/specializations\/keystones\/reset-all$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.specializations.keystones.reset-all", "RESET ALL KEYSTONES", (playerId) => duneDb.resetAllSpecializationKeystones(db, playerId));
  if (path.match(/^\/api\/players\/[^/]+\/crafting-recipes\/unlock$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.crafting-recipes.unlock", "UNLOCK CRAFTING RECIPE", (playerId, body) => duneDb.unlockCraftingRecipe(db, playerId, body));
  if (path.match(/^\/api\/players\/[^/]+\/crafting-recipes\/repair-research$/) && req.method === "POST") return recipeResearchRepairRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/research-items\/unlock$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.research-items.unlock", "UNLOCK RESEARCH ITEM", (playerId, body) => duneDb.unlockResearchItem(db, playerId, body));
  if (path.match(/^\/api\/players\/[^/]+\/research-items\/unlock-group$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.research-items.unlock-group", "UNLOCK RESEARCH GROUP", (playerId, body) => duneDb.unlockResearchGroup(db, playerId, body));
  if (path.match(/^\/api\/players\/[^/]+\/journey\/complete$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.journey.complete", "COMPLETE JOURNEY NODE", (playerId, body) => editPlayerJourney(playerId, body, duneDb.completeJourneyNode));
  if (path.match(/^\/api\/players\/[^/]+\/journey\/reset$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.journey.reset", "RESET JOURNEY NODE", (playerId, body) => editPlayerJourney(playerId, body, duneDb.resetJourneyNode));
  if (path.match(/^\/api\/players\/[^/]+\/tutorials\/complete$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.tutorials.complete", "COMPLETE TUTORIAL", (playerId, body) => duneDb.completeTutorial(db, playerId, body));
  if (path.match(/^\/api\/players\/[^/]+\/tutorials\/reset$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.tutorials.reset", "RESET TUTORIAL", (playerId, body) => duneDb.resetTutorial(db, playerId, body));
  if (path.match(/^\/api\/players\/[^/]+\/repair-items$/)) {
    if (bearer || config.mockMode || !evaluate(session, "players:repair")) return json(res, 403, { error: "Item repair requires a Console session with player repair permission." });
    if (req.method === "GET") {
      res.setHeader("Cache-Control", "no-store");
      return dbJson(res, () => duneDb.previewInventoryRepair(db, decodeURIComponent(path.split("/")[3])));
    }
    if (req.method === "POST") {
      return playerDbMutation(req, res, path, "players.repair-items", "REPAIR ITEMS", async (playerId, body) => {
        if (inventoryRepairRunning) throw new Error("Another inventory repair is in progress.");
        inventoryRepairRunning = true;
        try {
          return await duneDb.repairPlayerInventory(db, playerId, body.previewId, async () => {
            await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "restore-safety" } });
          });
        } finally {
          inventoryRepairRunning = false;
        }
      });
    }
    return json(res, 405, { error: "Method not allowed." });
  }
  if (path.match(/^\/api\/players\/[^/]+\/repair-gear$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.repair-gear", "REPAIR GEAR", (playerId) => duneDb.repairGear(db, playerId));
  if (path.match(/^\/api\/players\/[^/]+\/repair-vehicle-decay$/) && req.method === "POST") return playerVehicleDecayRepairRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/refuel-vehicle$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.refuel-vehicle", "REFUEL VEHICLE", (playerId, body) => {
    // The target vehicle id lives in the body, not the path, so it is not
    // known until after directDbMutation's readJson -- unlike the routes
    // below whose id comes from the URL, this can't pre-check into a 409
    // before the phrase/rate-limit gate. Surfaces as an ordinary 400 instead.
    if (vehicleDeletePending(Number(body?.vehicleId))) throw new Error(VEHICLE_DELETE_PENDING_MESSAGE);
    return duneDb.refuelVehicle(db, playerId, body);
  });
  if (path.match(/^\/api\/players\/[^/]+\/augment-item$/) && req.method === "POST") return playerDbMutation(req, res, path, "players.augment-item", "APPLY AUGMENTS", (playerId, body) => duneDb.augmentInventoryItem(db, playerId, body.itemId, { augments: body.augments, augmentQuality: body.augmentQuality }));
  if (path.match(/^\/api\/players\/[^/]+\/inventory\/[^/]+$/) && req.method === "DELETE") return inventoryDeleteRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/inventory\/[^/]+$/) && req.method === "PATCH") return inventoryUpdateRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/crafting-recipes\/repair-research$/) && req.method === "GET") return dbPlayerRoute(req, res, path, duneDb.inspectRecipeResearchRepairs);
  if (path.match(/^\/api\/players\/[^/]+\/crafting-recipes$/)) return dbPlayerRoute(req, res, path, duneDb.playerCraftingRecipes);
  if (path.match(/^\/api\/players\/[^/]+\/research-items$/)) return dbPlayerRoute(req, res, path, duneDb.playerResearchItems);
  if (path.match(/^\/api\/players\/[^/]+\/building-unlocks$/) && req.method === "GET") return buildingUnlocksRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/customizations$/) && req.method === "GET") return customizationGrantsRoute(req, res, path);
  if (path.match(/^\/api\/players\/[^/]+\/appearance$/) && req.method === "GET") return appearanceRoute(req, res, path, "player");
  if (path.match(/^\/api\/players\/[^/]+\/journey$/)) return dbPlayerRoute(req, res, path, async (database, playerId) => ({
    ...await duneDb.playerJourney(database, playerId, loadJourneyTagsData(config.repoRoot)), unverifiedBuild: await unverifiedJourneyBuild()
  }));
  if (path.match(/^\/api\/players\/[^/]+\/inventory$/)) return dbPlayerRoute(req, res, path, duneDb.playerInventoryAll);
  if (path.match(/^\/api\/players\/[^/]+\/vehicles$/) && req.method === "GET") return dbPlayerRoute(req, res, path, async (database, playerId) => ownedViewForSession(session, await duneDb.listVehicles(database, { ...resultErrorText(session), playerId, pageSize: 200, access: effectiveAccess(session, playerAccessParam(url)), ...playerVehicleLimits(session) })));
  if (path.match(/^\/api\/players\/[^/]+\/bases$/) && req.method === "GET") return dbPlayerRoute(req, res, path, async (database, playerId) => ownedViewForSession(session, await duneDb.listBases(database, {
    ...resultErrorText(session),
    playerId,
    q: url.searchParams.get("q") || "",
    page: 0,
    pageSize: 5000,
    access: effectiveAccess(session, playerAccessParam(url)),
    // A player session's result is redacted to
    // shared_with: [] below (ownedViewForSession -> redactSharedWith), but
    // the SQL itself still ORDERS by the real shared_count for
    // sortColumn=shared_with -- the row order leaks exactly the ranking the
    // redaction exists to hide. Force the default sort for a player
    // session; every other tier keeps the requested column unchanged.
    sortColumn: session?.tier === "player" ? "name" : (url.searchParams.get("sortColumn") || "name"),
    sortDirection: url.searchParams.get("sortDirection") || "asc"
  })));
  if (path.match(/^\/api\/players\/[^/]+\/currency$/)) return dbPlayerRoute(req, res, path, duneDb.playerCurrency);
  if (path.match(/^\/api\/players\/[^/]+\/solaris-coin$/)) return dbPlayerRoute(req, res, path, duneDb.playerSolarisCoinTotal);
  if (path.match(/^\/api\/players\/[^/]+\/processed-ice$/)) return dbPlayerRoute(req, res, path, duneDb.playerProcessedIceTotal);
  if (path.match(/^\/api\/players\/[^/]+\/factions$/)) return dbPlayerRoute(req, res, path, (database, playerId) => duneDb.playerFactions(database, playerId, loadJourneyTagsData(config.repoRoot)));
  if (path.match(/^\/api\/players\/[^/]+\/intel$/)) return dbPlayerRoute(req, res, path, duneDb.playerIntel);
  if (path.match(/^\/api\/players\/[^/]+\/specs$/)) return dbPlayerRoute(req, res, path, duneDb.playerSpecs);
  if (path.match(/^\/api\/players\/[^/]+\/landsraad$/) && req.method === "GET") return dbPlayerRoute(req, res, path, duneDb.playerLandsraad);
  if (path.match(/^\/api\/players\/[^/]+\/position$/)) return dbPlayerRoute(req, res, path, (database, playerId) => duneDb.playerPosition(database, playerId, resultErrorText(session)));
  if (path.match(/^\/api\/players\/[^/]+\/progression$/)) return dbPlayerRoute(req, res, path, duneDb.playerProgression);
  if (path.match(/^\/api\/players\/[^/]+\/vitals$/)) return dbPlayerRoute(req, res, path, duneDb.playerVitals);
  if (path.match(/^\/api\/players\/[^/]+\/dungeons$/) && req.method === "GET") return dbPlayerRoute(req, res, path, duneDb.playerDungeons);
  if (path.match(/^\/api\/players\/[^/]+\/events$/)) return dbPlayerUnsupported(req, res, path, "events");
  if (path.match(/^\/api\/players\/[^/]+\/stats$/)) return dbPlayerUnsupported(req, res, path, "stats");
  if (path.match(/^\/api\/players\/[^/]+\/history$/)) return dbPlayerUnsupported(req, res, path, "history");
  if (path.match(/^\/api\/players\/[^/]+$/)) return playerProfileRoute(req, res, path);

  if (path === "/api/storage") return dbJson(res, () => duneDb.listStorage(db));
  if (path.match(/^\/api\/storage\/[^/]+$/)) return dbJson(res, async () => ({ storage: (await duneDb.listStorage(db)).rows.find((row) => String(row.id) === decodeURIComponent(path.split("/")[3])) || null }));
  if (path.match(/^\/api\/storage\/[^/]+\/items$/)) return dbJson(res, () => duneDb.storageItems(db, decodeURIComponent(path.split("/")[3])));
  if (path.match(/^\/api\/storage\/[^/]+\/give-item$/) && req.method === "POST") return storageGiveItemRoute(req, res, path);
  if (path.match(/^\/api\/storage\/[^/]+\/export$/)) return exportJson(res, `storage-${decodeURIComponent(path.split("/")[3])}.json`, () => duneDb.storageItems(db, decodeURIComponent(path.split("/")[3])));
  if (path === "/api/blueprints" && req.method === "GET") return dbJson(res, () => listBlueprints(db));
  if (path === "/api/blueprints/community" && req.method === "GET") return communityBlueprintListRoute(res, url);
  if (path.match(/^\/api\/blueprints\/community\/[^/]+\/preview$/) && req.method === "GET") return communityBlueprintPreviewRoute(res, path);
  if (path.match(/^\/api\/blueprints\/community\/[^/]+\/install$/) && req.method === "POST") return communityBlueprintInstallRoute(req, res, path);
  if (path === "/api/blueprints/export" && req.method === "POST") return blueprintBulkExportRoute(req, res);
  if (path.match(/^\/api\/blueprints\/([^/]+)\/export$/) && req.method === "GET") return blueprintExportRoute(req, res, path);
  if (path === "/api/blueprints/import" && req.method === "POST") return blueprintImportRoute(req, res);
  if (path.match(/^\/api\/blueprints\/([^/]+)$/) && req.method === "DELETE") return blueprintsDeleteRoute(req, res, path);
  if (path === "/api/base-backups" && req.method === "GET") return baseBackupListRoute(res, url);
  if (path.match(/^\/api\/base-backups\/[^/]+\/export$/) && req.method === "GET") return baseBackupExportRoute(req, res, path);
  if (path === "/api/base-backups/import" && req.method === "POST") return baseBackupImportRoute(req, res);
  if (path.match(/^\/api\/base-backups\/[^/]+$/) && req.method === "PUT") return baseBackupUpdateRoute(req, res, path);
  if (path.match(/^\/api\/base-backups\/[^/]+$/) && req.method === "DELETE") return baseBackupDeleteRoute(req, res, path);
  if (path === "/api/care-package/capabilities") return json(res, 200, carePackageCapabilities());
  if (path === "/api/care-package/config" && req.method === "POST") return carePackageConfigRoute(req, res);
  if (path === "/api/care-package/config") return json(res, 200, carePackageConfig(config));
  if (path === "/api/care-package/history/clear" && req.method === "POST") return carePackageClearHistoryRoute(req, res);
  if (path === "/api/care-package/grants" || path === "/api/care-package/history") return json(res, 200, carePackageHistory(config, url.searchParams.get("limit") || 100));
  if (path === "/api/care-package/eligible") return carePackageEligibleRoute(req, res);
  if (path === "/api/care-package/grant-eligible" && req.method === "POST") return carePackageGrantEligibleRoute(req, res);
  if (path === "/api/care-package/run" && req.method === "POST") return carePackageRunRoute(req, res);
  if (path.match(/^\/api\/care-package\/grant\/[^/]+$/) && req.method === "POST") return carePackageGrantRoute(req, res, path);
  if (path.match(/^\/api\/care-package\/retry\/[^/]+$/) && req.method === "POST") return carePackageRetryRoute(req, res, path);
  if (path === "/api/care-package/enable" && req.method === "POST") return carePackageEnableRoute(req, res, true);
  if (path === "/api/care-package/disable" && req.method === "POST") return carePackageEnableRoute(req, res, false);

  if (path === "/api/map/status") return mapStatusRoute(res, url);
  if (path === "/api/map/capabilities") return dbJson(res, async () => filterMapAccess({ capabilities: await duneDb.liveMapCapabilities(db) }, action => principalMay(req, action)).capabilities);
  if (path === "/api/map/teleport-player" && req.method === "POST") return liveMapTeleportPlayerRoute(req, res);
  if (path === "/api/map/partitions") return dbJson(res, () => duneDb.liveMapPartitions(db));
  if (path === "/api/map/markers") return liveMapMarkersRoute(req, res, url);
  if (path === "/api/map/players") return dbJson(res, () => duneDb.liveMapPlayers(db, url.searchParams.get("map") || "", resultErrorText(session)));
  if (path === "/api/map/bases") return dbJson(res, () => duneDb.liveMapBases(db, url.searchParams.get("map") || "", resultErrorText(session)));
  if (path === "/api/map/storage") return dbJson(res, () => duneDb.liveMapStorage(db, url.searchParams.get("map") || "", resultErrorText(session)));
  if (path === "/api/map/services") return dbJson(res, () => duneDb.liveMapServices(db, url.searchParams.get("map") || ""));
  if (path === "/api/map/spice") return dbJson(res, () => liveMapSpice(db, config, url.searchParams.get("map") || "", { partitionId: url.searchParams.get("partitionId") || "" }));
  if (path === "/api/map/poi") return dbJson(res, () => liveMapPoi(db, url.searchParams.get("map") || "", { repoRoot: config.repoRoot }));
  if (path === "/api/map/overlays") return dbJson(res, async () => filterMapAccess(await duneDb.liveMapMarkers(db, url.searchParams.get("map") || "", resultErrorText(session)), action => principalMay(req, action)));
  if (path === "/api/maps/mode" && req.method === "POST") return confirmedTask(req, res, "maps", "mapsSetMode", {}, "SET MAP MODE");
  if (path === "/api/maps/settings" && req.method === "POST") return mapSettingsRoute(req, res);
  if (path === "/api/maps/runtime-settings" && req.method === "POST") return mapsRuntimeSettingsRoute(req, res);
  if (path === "/api/maps/runtime-settings") return json(res, 200, readMapsRuntimeSettings());
  if (path === "/api/maps/idle" && req.method === "GET") {
    const setting = (key) => readEnvFileValue(key) || process.env[key];
    return json(res, 200, readMapIdleState(config.repoRoot, {
      defaultValue: setting("DUNE_AUTOSCALER_IDLE_SECONDS"),
      policyPath: setting("DUNE_MAP_MODES_FILE"),
      countdownPath: setting("DUNE_AUTOSCALER_STATE_FILE")
    }), { "cache-control": "private, no-store" });
  }
  if (path === "/api/maps") return mapsListRoute(res, url);
  if (path === "/api/maps/mode") return commandJson(res, "mapsMode", { map: url.searchParams.get("map") || "" });
  if (path === "/api/maps/reconcile" && req.method === "POST") return confirmedTask(req, res, "maps", "mapsReconcile", {}, "RECONCILE MAPS");
  if (path === "/api/maps/spawn" && req.method === "POST") return confirmedTask(req, res, "maps", "mapsSpawn", {}, "SPAWN MAP");
  if (path === "/api/maps/despawn" && req.method === "POST") return confirmedTask(req, res, "maps", "mapsDespawn", {}, "DESPAWN MAP");
  // Restart for a map with no managed service: one task that despawns then
  // respawns its partition. task() audits and validates the target for us.
  if (path === "/api/maps/respawn" && req.method === "POST") return confirmedTask(req, res, "maps", "mapsRespawn", {}, "RESTART MAP");
  if (path === "/api/maps/autoscaler" && req.method === "POST") return confirmedTask(req, res, "maps", "autoscalerAction", {}, "AUTOSCALER CHANGE");
  if (path === "/api/maps/autoscaler") return commandJson(res, "autoscalerStatus");
  if (path === "/api/maps/memory" && req.method === "POST") return memoryRoute(req, res);
  if (path === "/api/maps/memory/balancer" && req.method === "POST") return memoryBalancerRoute(req, res);
  if (path === "/api/maps/memory/balancer") return json(res, 200, memoryBalancer.publicState());
  if (path === "/api/maps/memory/swap" && req.method === "POST") return memorySwapRoute(req, res);
  if (path === "/api/maps/memory/swap") return memorySwapStatusRoute(res);
  if (path === "/api/maps/memory/live") return liveMapMemoryRoute(res);
  if (path === "/api/maps/memory") return commandJson(res, "memoryStatus");
  if (path.match(/^\/api\/maps\/spicefields\/[^/]+$/) && req.method === "PATCH") return mapsSpicefieldUpdateRoute(req, res, path);
  if (path === "/api/maps/spicefields") return dbJson(res, () => duneDb.listSpicefieldTypes(db));
  if (path === "/api/maps/combat-state") return mapCombatStateRoute(res, url);
  if (path === "/api/maps/choam-terminals/capture" && req.method === "GET") return mapsChoamTerminalCaptureRoute(res, url.searchParams.get("tradeCenterKey") || "", url.searchParams.get("playerId") || "", url.searchParams);
  if (path === "/api/maps/choam-terminals/position" && req.method === "POST") return mapsChoamTerminalPositionSaveRoute(req, res);
  if (path === "/api/maps/choam-terminals/position" && req.method === "DELETE") return mapsChoamTerminalPositionClearRoute(req, res);
  if (path === "/api/maps/choam-terminals" && req.method === "POST") return mapsChoamTerminalInstallRoute(req, res);
  if (path === "/api/maps/choam-terminals" && req.method === "DELETE") return mapsChoamTerminalRemoveRoute(req, res);
  if (path === "/api/maps/choam-terminals") return dbJson(res, () => choamTerminalOverview(db));
  if (path === "/api/exchange/items") return dbJson(res, () => {
    return listExchangeItems(db, {
      q: url.searchParams.get("q") || "",
      page: url.searchParams.get("page") || 0,
      pageSize: url.searchParams.get("pageSize") || 50,
      sortColumn: url.searchParams.get("sortColumn") || "display_name",
      sortDirection: url.searchParams.get("sortDirection") || "asc",
      owner: url.searchParams.get("owner") || "all",
      category: url.searchParams.get("category") || "",
      ...exchangeOwnerFilters(),
      repoRoot: config.repoRoot
    });
  });
  if (path === "/api/exchange/board") return dbJson(res, () => {
    const query = Object.fromEntries(["q", "templateId", "page", "pageSize", "sortColumn", "sortDirection", "view", "category", "tier", "quality"]
      .filter((name) => url.searchParams.has(name)).map((name) => [name, url.searchParams.get(name)]));
    return listExchangeBoard(db, {
      ...query,
      ...exchangeOwnerFilters(),
      repoRoot: config.repoRoot
    });
  });
  if (path === "/api/exchange/listings") return dbJson(res, () => {
    return listExchangeListings(db, {
      templateId: url.searchParams.get("templateId") || "",
      qualityLevel: url.searchParams.get("quality") || "",
      owner: url.searchParams.get("owner") || "all",
      ...exchangeOwnerFilters()
    });
  });
  if (path === "/api/exchange/stats") return dbJson(res, () => {
    return exchangeStats(db, exchangeOwnerFilters());
  });
  if (path === "/api/exchange/transactions/overview") return dbJson(res, () => {
    const query = Object.fromEntries(["q", "hours", "party", "exchangeId", "templateId", "ownerId", "since", "until", "timeZone"]
      .filter((name) => url.searchParams.has(name)).map((name) => [name, url.searchParams.get(name)]));
    return exchangeTransactionOverview(db, {
      ...query,
      ...exchangeOwnerFilters(),
      repoRoot: config.repoRoot
    });
  });
  if (path === "/api/exchange/transactions") return dbJson(res, () => {
    const interval = url.searchParams.has("from") || url.searchParams.has("to") || url.searchParams.has("account") ? {
      from: url.searchParams.get("from"), to: url.searchParams.get("to"), account: url.searchParams.get("account")
    } : null;
    // Matching source and original owners can reveal participant context
    // beyond the primary party shown in ordinary Exchange history.
    if (interval && (!serverActivityAccess(req.authSession) || req.authApiKey)) {
      throw Object.assign(new Error("Your account does not have permission to access this resource."), { statusCode: 403 });
    }
    return listExchangeTransactions(db, {
      q: url.searchParams.get("q") || "",
      page: url.searchParams.get("page") || 0,
      pageSize: url.searchParams.get("pageSize") || 50,
      hours: url.searchParams.get("hours") || 168,
      party: url.searchParams.get("party") || "all",
      exchangeId: url.searchParams.get("exchangeId") || "",
      templateId: url.searchParams.get("templateId") || "",
      ownerId: url.searchParams.get("ownerId") || "",
      quality: url.searchParams.get("quality") || "",
      since: url.searchParams.get("since") || "",
      until: url.searchParams.get("until") || "",
      interval,
      exportMode: url.searchParams.get("export") === "1",
      ...exchangeOwnerFilters(),
      repoRoot: config.repoRoot
    });
  });
  if (path === "/api/exchange/config" && req.method === "GET") return json(res, 200, { ...readExchangeConfig(config.repoRoot), canConfigure: principalMay(req, "exchange:write-config") });
  if (path === "/api/exchange/config" && req.method === "POST") return exchangeConfigSaveRoute(req, res);
  if (path === "/api/exchange/market" && req.method === "GET") return dbJson(res, async () => ({ ...await marketBotStatus(config, db), canWrite: principalMay(req, "exchange:market-write") }));
  if (path === "/api/exchange/market/exchanges" && req.method === "GET") return dbJson(res, () => listMarketExchanges(db));
  if (path === "/api/exchange/market/buyback/probe" && req.method === "POST") return marketBuybackProbeRoute(req, res);
  if (path === "/api/exchange/market/buyback/log" && req.method === "GET") return marketBuybackLogRoute(req, res);
  if (path === "/api/exchange/market/buyback/log" && req.method === "POST") return marketBuybackLogRefreshRoute(req, res);
  if (path === "/api/exchange/market/buyback/log/clear" && req.method === "POST") return marketBuybackLogClearRoute(req, res);
  if (path === "/api/exchange/market/buyback/schedule" && req.method === "POST") return marketScheduleSaveRoute(req, res, "buyback");
  if (path === "/api/exchange/market/seed/schedule" && req.method === "POST") return marketScheduleSaveRoute(req, res, "seed");
  if (path === "/api/exchange/market/buyback/run" && req.method === "POST") return marketRunNowRoute(req, res, "buyback");
  if (path === "/api/exchange/market/seed/run" && req.method === "POST") return marketRunNowRoute(req, res, "seed");
  if (path === "/api/exchange/market/seed/clear" && req.method === "POST") return marketUnseedRoute(req, res);
  if (path === "/api/exchange/market/settings" && req.method === "POST") return marketSettingsSaveRoute(req, res);
  if (path === "/api/exchange/market/plans/csv" && req.method === "GET") return marketSeedPlanCsvDownloadRoute(req, res, url);
  if (path === "/api/exchange/market/plans/csv" && req.method === "POST") return marketSeedPlanCsvUploadRoute(req, res);
  if (path === "/api/exchange/market/plans/active" && req.method === "POST") return marketSeedPlanActiveRoute(req, res);
  if (path === "/api/exchange/market/plans/name" && req.method === "POST") return marketSeedPlanRenameRoute(req, res);
  if (path === "/api/exchange/market/plans/save-as" && req.method === "POST") return marketSeedPlanSaveAsRoute(req, res);
  if (path === "/api/exchange/market/items" && req.method === "GET") return marketItemsListRoute(res);
  if (path === "/api/exchange/market/items" && req.method === "POST") return marketItemsSaveRoute(req, res);
  if (path === "/api/exchange/market/items/catalog" && req.method === "GET") return marketItemsCatalogRoute(res, url);
  if (path === "/api/maps/user-settings/schema") return userSettingsSchemaRoute(res);
  if (path === "/api/maps/user-settings/restart-pending") return json(res, 200, { pending: existsSync(resolve(config.repoRoot, "runtime/generated/landsraad-restart-required")) });
  if (path === "/api/maps/user-settings/deferred-pending") return json(res, 200, readDeferredRestartPending(config));
  if (path === "/api/maps/user-settings/values") return userSettingsValuesRoute(req, res, url);
  if (path === "/api/maps/user-settings/raw" && req.method === "POST") return userSettingsRawWriteRoute(req, res);
  if (path === "/api/maps/user-settings/raw") return userSettingsRawRoute(req, res, url);
  if (path === "/api/maps/user-settings/save" && req.method === "POST") return userSettingsSaveRoute(req, res);
  if (path === "/api/maps/user-settings/reset" && req.method === "POST") return userSettingsResetRoute(req, res);
  if (path === "/api/maps/userengine") {
    const data = config.mockMode ? mockCommand("userSettingsEngineValues") : await safeCommand("userSettingsEngineValues");
    return json(res, 200, { ...data, stdout: settingsOutput(req, data.stdout), stderr: maskSettingsSecrets(data.stderr) });
  }
  if (path === "/api/maps/usergame") {
    const map = url.searchParams.get("map") || "Survival_1";
    const operation = map === "__global__" ? "userSettingsGlobalValues" : url.searchParams.get("partitionId") ? "userSettingsPartitionValues" : "userSettingsMapValues";
    return safeCommandJson(res, operation, { map, partitionId: url.searchParams.get("partitionId") || "1" });
  }
  if (path === "/api/maps/user-settings/materialize" && req.method === "POST") return confirmedTask(req, res, "maps", "userSettingsMaterializeCurrent", {}, "REFRESH MAP SETTINGS");
  if (path === "/api/sietches") return commandJson(res, "sietchesList");
  if (path === "/api/sietches/dimensions") return commandJson(res, url.searchParams.get("ids") === "1" ? "sietchesDimensionIds" : "sietchesDimensions", { map: url.searchParams.get("map") || "Survival_1" });
  if (path === "/api/sietches/update" && req.method === "POST") return sietchesUpdateRoute(req, res);
  if (path === "/api/deepdesert") return commandJson(res, "deepdesertStatus");
  if (path === "/api/deepdesert/update" && req.method === "POST") return deepDesertUpdateRoute(req, res);
  if (path === "/api/settings/public-directory" && req.method === "POST") return publicDirectorySettingsRoute(req, res);
  if (path === "/api/settings/public-directory/claim" && req.method === "POST") return publicDirectoryClaimRoute(req, res);
  if (path === "/api/settings/server-startup" && req.method === "POST") return serverStartupSettingsRoute(req, res);
  if (path === "/api/settings/webhooks" && req.method === "GET") return json(res, 200, webhookNotifier.view());
  if (path === "/api/settings/webhooks" && req.method === "POST") return webhookSettingsRoute(req, res);
  if (path === "/api/settings/webhooks/test" && req.method === "POST") return webhookTestRoute(req, res);
  if (path === "/api/settings/experimental-tanks" && req.method === "GET") {
    const result = await runDune(config, buildDuneArgs("experimentalTanksStatus"));
    if (result.code !== 0) return json(res, 503, { error: result.stderr || "Experimental Tank settings could not be read.", ...(result.stderr ? {} : { [PUBLIC_ERROR]: true }) });
    const queued = restartQueue.readState(config).entries.find((entry) => entry.operation === "experimentalTanksApply");
    return json(res, 200, { ...JSON.parse(result.stdout), queuedEntryId: queued?.id || null,
      queuedEnabled: typeof queued?.payload?.enabled === "boolean" ? queued.payload.enabled : null });
  }
  if (path === "/api/settings/experimental-tanks" && req.method === "POST") {
    return task(req, res, "settings", "experimentalTanksApply", await readJson(req));
  }
  if (path === "/api/settings/discord-bot" && req.method === "GET") {
    return json(res, 200, readDiscordBotSettingsState(config));
  }
  // Both /enable and /role-ids below need the same "non-object body -> {}"
  // guard and the same "field omitted from body -> keep the tier's current
  // value" fallback, 3 times each (player/moderator/admin), so the two
  // helpers are shared.
  function normalizeSettingsBody(parsedBody) {
    return parsedBody && typeof parsedBody === "object" && !Array.isArray(parsedBody) ? parsedBody : {};
  }
  // The current, already-persisted value is trusted as-is when the field is
  // absent; only a field present in the body goes through the strict
  // validator. Re-validating an omitted field would reject a request that
  // never touched that tier whenever a legacy or hand-edited .env entry does
  // not match SNOWFLAKE_PATTERN (discordRoleMappingFromEnv() never validated
  // .env-sourced role IDs against it).
  function resolveRoleIdsTier(body, fieldName, currentTierIds) {
    if (!(fieldName in body)) return { ok: true, roleIds: currentTierIds };
    return validateDiscordRoleIds(body[fieldName]);
  }
  // An enabled adapter checks this setting on every command. Older clients
  // also send it with role changes. Refuse an unusable cutover on every path.
  function unavailableHostedSwitch(choice, current = readDiscordBotSettingsState(config)) {
    return choice === "hosted" && current.enabled && current.deploymentChoice !== "hosted" && !current.hostedServiceConfigured;
  }
  if (path === "/api/settings/discord-bot/choice" && req.method === "POST") {
    const body = await readJson(req);
    if (body.deploymentChoice !== "hosted" && body.deploymentChoice !== "self-hosted") {
      return json(res, 400, { error: "deploymentChoice must be \"hosted\" or \"self-hosted\"" });
    }
    if (unavailableHostedSwitch(body.deploymentChoice)) {
      return refuseHostedServiceNotConfigured(req, res, "settings.discord-bot.choice-updated");
    }
    const { result, removal } = await changeDeploymentChoice(req, body.deploymentChoice, () => setDeploymentChoice(config, body.deploymentChoice));
    audit(config, req, "settings.discord-bot.choice-updated", { deploymentChoice: body.deploymentChoice });
    if (result.tokenReplaced) auditHostedBotTokenReplaced(req, "left_hosted_bot");
    return json(res, 200, { ok: true, ...(result.tokenReplaced ? { tokenReplaced: true } : {}), ...(removal ? { removal } : {}) });
  }
  if (path === "/api/settings/discord-bot/enable" && req.method === "POST") {
    const body = normalizeSettingsBody(await readJson(req));
    // API-REFERENCE.md documents these 3 fields as optional, so a caller can
    // update one tier at a time. validateDiscordRoleIds() treats an omitted
    // field like an explicitly empty one, and the write below persists all 3
    // tiers, so currentState is read BEFORE validation and the tier's current
    // value is substituted whenever the field is absent from the body (an `in`
    // check, not a falsy check: an explicit `""` still means "clear this
    // tier"). DiscordBotSection.tsx always sends all three fields together.
    const currentState = readDiscordBotSettingsState(config);
    const player = resolveRoleIdsTier(body, "playerRoleIds", currentState.roleIds.player);
    if (!player.ok) return json(res, 400, { error: player.error });
    const moderator = resolveRoleIdsTier(body, "moderatorRoleIds", currentState.roleIds.moderator);
    if (!moderator.ok) return json(res, 400, { error: moderator.error });
    const admin = resolveRoleIdsTier(body, "adminRoleIds", currentState.roleIds.admin);
    if (!admin.ok) return json(res, 400, { error: admin.error });

    // Per policy.js, Discord's "admin" bot-command tier grants nearly every
    // non-self-scoped capability, so a request that changes which roles map to
    // it requires owner. The route's own action, updates:apply, is a
    // crown-jewel action that only the owner tier can be granted, so this
    // explicit tier check is a second gate that does not depend on policy
    // resolution. Player/moderator role-ID changes are unaffected.
    if (discordAdminRoleIdsChanged(currentState.roleIds.admin, admin.roleIds) && session.tier !== "owner") {
      audit(config, req, "settings.discord-bot.enable", { ok: false, reason: "admin_role_change_requires_owner" });
      return json(res, 403, { error: "Changing admin-tier Discord role mappings requires owner access." });
    }

    // applyDiscordBotEnableRequest() only mints a fresh token on a first
    // enable. Once the adapter is enabled, a repeat POST here behaves like
    // /role-ids (token-safe, idempotent), so a caller holding updates:apply
    // cannot re-mint the live token, which the owner-only
    // settings:discord-bot-regenerate-token action reserves.
    // Choosing the hosted bot while enabling is the hosted setup's own enable (recorded, so that a
    // failed attempt may switch it off again); an adapter enabled with any other choice is the operator's.
    if (unavailableHostedSwitch(body.deploymentChoice, currentState)) {
      return refuseHostedServiceNotConfigured(req, res, "settings.discord-bot.enable");
    }
    const { result, removal } = await changeDeploymentChoice(req, body.deploymentChoice, () => applyDiscordBotEnableRequest(config, { player: player.roleIds, moderator: moderator.roleIds, admin: admin.roleIds }, { deploymentChoice: body.deploymentChoice, byHostedSetup: body.deploymentChoice === "hosted" }));
    audit(config, req, "settings.discord-bot.enable", { playerCount: player.roleIds.length, moderatorCount: moderator.roleIds.length, adminCount: admin.roleIds.length, tokenMinted: result.tokenMinted });
    // Persisting (.env + token file, above) and applying are two separate
    // calls -- see POST .../restart below -- so the frontend can reveal the
    // one-time token before anything else happens.
    const responseBody = removal ? { removal } : {};
    if (result.tokenMinted) responseBody.token = result.token;
    if (result.tokenReplaced) {
      auditHostedBotTokenReplaced(req, "left_hosted_bot");
      responseBody.tokenReplaced = true;
    }
    // A new token ends what the service could take roles with.
    if (!result.tokenMinted) Object.assign(responseBody, await sendSavedRoles(req));
    // The body may carry a one-time token: never let a cache keep it.
    return json(res, 200, responseBody, { "cache-control": "no-store" });
  }
  // /enable and /role-ids already mirror every setting they touch straight into
  // the running process's own process.env/config (see updateDiscordBotRoleIds's
  // and the oauth-config/oauth-secret routes' own comments), so by the time this
  // route is called the change is already live. No container is recreated: a
  // Docker Compose `--force-recreate` is not an atomic swap, and a failed one
  // can leave the console down. This route re-reads the saved values from
  // .env, as the console does when it starts (see
  // integrations/discord/managedEnv.js).
  if (path === "/api/settings/discord-bot/restart" && req.method === "POST") {
    const wereUnreadable = savedDiscordSettingsUnreadable();
    try {
      await reloadDiscordBotSettings(config);
    } catch {
      audit(config, req, "settings.discord-bot.restart", { ok: false });
      return json(res, 500, { error: "Failed to reload the Discord Bot settings. Check the console's filesystem permissions and try again." });
    }
    // What the start of the console could not do while the settings were unreadable.
    if (wereUnreadable) {
      await endUnconfirmedHostedBotAttempt();
      await hostedUnregister.start();
      warnIfHostedAdapterClosed();
    }
    audit(config, req, "settings.discord-bot.restart", {});
    return json(res, 200, { ok: true, applied: true });
  }
  if (path === "/api/settings/discord-bot/role-ids" && req.method === "POST") {
    const body = normalizeSettingsBody(await readJson(req));
    // Same as /enable above: an omitted field preserves its tier's current
    // mapping instead of wiping it, matching the "optional" fields in
    // API-REFERENCE.md.
    const currentState = readDiscordBotSettingsState(config);
    const player = resolveRoleIdsTier(body, "playerRoleIds", currentState.roleIds.player);
    if (!player.ok) return json(res, 400, { error: player.error });
    const moderator = resolveRoleIdsTier(body, "moderatorRoleIds", currentState.roleIds.moderator);
    if (!moderator.ok) return json(res, 400, { error: moderator.error });
    const admin = resolveRoleIdsTier(body, "adminRoleIds", currentState.roleIds.admin);
    if (!admin.ok) return json(res, 400, { error: admin.error });

    // Same owner-only gate as /enable above.
    if (discordAdminRoleIdsChanged(currentState.roleIds.admin, admin.roleIds) && session.tier !== "owner") {
      audit(config, req, "settings.discord-bot.role-ids-updated", { ok: false, reason: "admin_role_change_requires_owner" });
      return json(res, 403, { error: "Changing admin-tier Discord role mappings requires owner access." });
    }

    if (unavailableHostedSwitch(body.deploymentChoice, currentState)) {
      return refuseHostedServiceNotConfigured(req, res, "settings.discord-bot.role-ids-updated");
    }
    const { result, removal } = await changeDeploymentChoice(req, body.deploymentChoice, () => updateDiscordBotRoleIds(config, { player: player.roleIds, moderator: moderator.roleIds, admin: admin.roleIds }, { deploymentChoice: body.deploymentChoice }));
    audit(config, req, "settings.discord-bot.role-ids-updated", { playerCount: player.roleIds.length, moderatorCount: moderator.roleIds.length, adminCount: admin.roleIds.length });
    if (result.tokenReplaced) auditHostedBotTokenReplaced(req, "left_hosted_bot");
    // updateDiscordBotRoleIds() already mirrors these role IDs into the
    // running process's own process.env (see its own comment), so nothing
    // needs to be queued for them to take effect here. The hosted bot decides with
    // its own copy: it is sent now, and a failure there never undoes the save.
    return json(res, 200, { ok: true, ...(result.tokenReplaced ? { tokenReplaced: true } : {}), ...(removal ? { removal } : {}), ...await sendSavedRoles(req) });
  }
  if (path === "/api/settings/discord-bot/regenerate-token" && req.method === "POST") {
    // The hosted bot service may keep nothing that belongs to the old token.
    const { result, removal } = await endHostedConnection({ trigger: "rotate", req });
    audit(config, req, "settings.discord-bot.token-regenerated", {});
    return json(res, 200, { ok: true, token: result.token, ...(removal ? { removal } : {}) }, { "cache-control": "no-store" });
  }
  // Returns the feature to "never configured". Persists the reset (see
  // disableDiscordBotAdapter()'s own comment for exactly what it wipes);
  // like /enable, it does not apply itself -- the frontend calls the shared
  // POST .../restart route separately once the operator has acknowledged the
  // change in the confirm dialog.
  if (path === "/api/settings/discord-bot/disable" && req.method === "POST") {
    // A connected server is first removed from the hosted bot service. localOnly leaves
    // the service out.
    const body = await readJson(req);
    const { removal } = await endHostedConnection({ trigger: "disable", localOnly: body?.localOnly === true, req });
    audit(config, req, "settings.discord-bot.disabled", {});
    return json(res, 200, { ok: true, ...(removal ? { removal } : {}) });
  }
  // "Connect to hosted bot" has its own Discord Application, independent of
  // the console-sign-in Application in Settings -> Discord OAuth: the two
  // capabilities are unrelated and neither requires the other configured.
  // These 2 routes configure it under Settings -> Discord Bot. Config (this
  // route) and secret (the next route) are split for the same reason
  // /api/setup/write-oauth-config and /api/setup/save-oauth-secret are: a
  // secret needs its own file/permissions handling, a plain client ID/URL
  // does not.
  if (path === "/api/settings/discord-bot/oauth-config" && req.method === "POST") {
    const body = await readJson(req);
    if (body.clientId !== undefined && body.clientId !== "" && !DISCORD_SNOWFLAKE_RE.test(String(body.clientId))) {
      return json(res, 400, { error: "Client ID must be a valid Discord snowflake" });
    }
    if (body.redirectUri !== undefined && body.redirectUri !== "" && !isSafeRedirectUri(String(body.redirectUri))) {
      return json(res, 400, { error: "Redirect URI must be an http or https URL made only of letters, digits and . _ ~ : / ? # @ & = % + -" });
    }
    // config.discordHostedBotOAuthClientId/RedirectUri/ClientSecret are read
    // once at boot into the long-lived `config` object, so a save here is
    // mirrored into `config` directly (the way process.env[...] is for the
    // token and role-ID settings); otherwise it would have no live effect until
    // a process restart. The write is awaited and `config` is only mutated
    // after it lands, so a failed write (EACCES, ENOSPC, read-only mount) is
    // reported to the operator instead of being told it saved and then
    // reverting at the next restart. Both values go out in one write, so a
    // failure can never leave one saved without the other.
    const changed = {};
    if (body.clientId !== undefined) changed.DISCORD_HOSTED_BOT_OAUTH_CLIENT_ID = String(body.clientId);
    if (body.redirectUri !== undefined) changed.DISCORD_HOSTED_BOT_OAUTH_REDIRECT_URI = String(body.redirectUri);
    try {
      if (Object.keys(changed).length) await updateEnvFileValues(changed);
    } catch {
      return json(res, 500, { error: "Failed to save the Discord Bot OAuth configuration. Check the console's filesystem permissions and try again." });
    }
    if (body.clientId !== undefined) config.discordHostedBotOAuthClientId = String(body.clientId);
    if (body.redirectUri !== undefined) config.discordHostedBotOAuthRedirectUri = String(body.redirectUri);
    audit(config, req, "settings.discord-bot.oauth-config-updated", {});
    return json(res, 200, { ok: true });
  }
  if (path === "/api/settings/discord-bot/oauth-secret" && req.method === "POST") {
    // Deliberately NOT env-managed-gated, unlike saveOAuthClientSecret()'s
    // sibling check for DISCORD_OAUTH_CLIENT_SECRET:
    // runtime/scripts/lib/console-secrets-env.sh's
    // export_discord_hosted_bot_oauth_client_secret() re-exports THIS FILE
    // as this exact env var on every restart/recreate -- the documented,
    // sole intended write path for this secret -- so a process.env-presence
    // check can never distinguish "operator set a real override" from "the
    // shell exported what this very route already wrote," and would
    // self-lock this route permanently 400 after the very first successful
    // save.
    const body = await readJson(req);
    // Length is checked on the trimmed value, which is also what is stored.
    const secret = typeof body.secret === "string" ? body.secret.trim() : "";
    if (secret.length < 20) {
      return json(res, 400, { error: "Client secret must be at least 20 characters." });
    }
    // After the encrypted-store migration only the encrypted copy is read, so a
    // plaintext write would answer 200, be forgotten at the next restart and
    // leave a readable copy on disk. Say so instead.
    if (hostedBotClientSecretMigrated(config.repoRoot)) {
      return json(res, 409, { error: "This client secret is in the encrypted store (or the console could not check, see its log), so it cannot be replaced here. Put the new value in runtime/secrets/discord-hosted-bot-oauth-client-secret.txt, run `dune secrets migrate discord-hosted-bot-oauth-client-secret`, then `dune secrets cleanup-legacy discord-hosted-bot-oauth-client-secret`, then restart the console (`dune console restart`) so it uses the new value." });
    }
    const dir = config.secretsDir;
    const secretPath = resolve(dir, "discord-hosted-bot-oauth-client-secret.txt");
    let fileWritten = false;
    let envUnreadable = false;
    try {
      mkdirSync(dir, { recursive: true });
      // Write a temp file next to the target and rename it into place, so a
      // failure part way through (for example a full disk) leaves the previous
      // secret file untouched instead of truncated.
      const tempPath = resolve(dir, `.discord-hosted-bot-oauth-client-secret.${randomUUID()}.tmp`);
      try {
        writeFileSync(tempPath, `${secret}\n`, { mode: 0o600, flag: "wx" });
        chmodSync(tempPath, 0o600);
        renameSync(tempPath, secretPath);
      } catch (error) {
        try { unlinkSync(tempPath); } catch { /* the temp file may not exist */ }
        throw error;
      }
      fileWritten = true;
      // A copy of the secret in .env would win over the file at the next start.
      envUnreadable = true;
      const envHasCopy = readEnvFileSettings(config.repoRoot).get(HOSTED_BOT_CLIENT_SECRET_KEY)?.value;
      envUnreadable = false;
      if (envHasCopy) {
        await updateEnvFileValues({ [HOSTED_BOT_CLIENT_SECRET_KEY]: "" });
      }
    } catch (error) {
      console.error(`settings.discord-bot.oauth-secret failed: ${redact(error?.message || "Unexpected error.")}`);
      if (fileWritten) {
        audit(config, req, "settings.discord-bot.oauth-secret-updated", { ok: false, reason: envUnreadable ? "env_unreadable" : "env_copy_not_cleared" });
        if (envUnreadable) {
          return json(res, 500, { error: "The new client secret was saved to its file, but .env could not be read to check for an old copy of the secret. If DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET is set in .env it still overrides the new one: remove or clear it, then restart the console." });
        }
        return json(res, 500, { error: "The new client secret was saved to its file, but a copy of the old secret in .env could not be cleared and still overrides it. Remove or clear DISCORD_HOSTED_BOT_OAUTH_CLIENT_SECRET in .env, then restart the console." });
      }
      return json(res, 500, { error: "Failed to save client secret." });
    }
    // Mirror into the live `config` object immediately, same reasoning as the
    // sibling oauth-config route above: the shell-level
    // export_discord_hosted_bot_oauth_client_secret() re-export only runs on a
    // restart or recreate.
    config.discordHostedBotOAuthClientSecret = secret;
    process.env[HOSTED_BOT_CLIENT_SECRET_KEY] = config.discordHostedBotOAuthClientSecret;
    audit(config, req, "settings.discord-bot.oauth-secret-updated", { secret: "<redacted>" });
    return json(res, 200, { ok: true });
  }

  // ---- Hosted-bot console-initiated OAuth registration ----
  // Deliberately dispatched here, in the post-auth/post-IAM block alongside
  // the sibling /api/settings/discord-bot* routes above -- unlike
  // console-login's own OAuth routes (/api/auth/discord/start/callback,
  // dispatched further up, BEFORE `auth.requireAuth()`/`evaluate()`), these
  // 3 routes need an already-logged-in, already-authorized console session:
  // this flow connects an existing console to the hosted bot, it does not
  // establish console access in the first place.
  if (path === "/api/integrations/discord/hosted-bot/oauth/start" && req.method === "GET") {
    // This GET route is exempt from CSRF-token enforcement
    // (auth.js's requireAuth() only checks x-csrf-token on non-GET/HEAD/
    // OPTIONS methods, app-wide) and SameSite=Lax still permits it on a
    // top-level cross-site navigation, so a page in another tab could send a
    // logged-in operator's browser here. Browsers label such a navigation in
    // Sec-Fetch-Site, which a page cannot set, so it is refused. A request
    // without the header (an older browser, or plain http) is still served;
    // the route stays owner-only, the pending-state store is capacity-capped
    // and TTL-bound, and Discord ownership is re-checked downstream.
    if (isCrossSiteNavigation(req)) {
      audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/oauth/start"), "hosted-bot.oauth.start", { ok: false, reason: "cross_site_navigation" });
      return signedOutPage(req, res, 403, "crossSite", "cross_site_navigation", "Start this connection from the console's Settings page.");
    }
    // Fail-closed, cheapest check first, like /register: a console that has
    // never opted into the hosted deployment must never start a Discord
    // round-trip for this purpose, whether or not Discord OAuth itself is
    // configured.
    const botSettingsState = readDiscordBotSettingsState(config);
    if (botSettingsState.deploymentChoice !== "hosted") {
      audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/oauth/start"), "hosted-bot.oauth.start", { ok: false, reason: "not_hosted_choice" });
      // This route is reached by a top-level browser navigation, not an AJAX
      // call, so every failure in this handler (and in /oauth/callback below)
      // renders a signed-out error page as HTML; a bare JSON body would replace the
      // whole console UI with raw text.
      return signedOutPage(req, res, 403, "notTurnedOn", "not_hosted_choice", "This console isn't configured for the hosted bot.");
    }
    if (!config.discordHostedBotOAuthClientId || !config.discordHostedBotOAuthClientSecret || !config.discordHostedBotOAuthRedirectUri) {
      // Console sign-in and the hosted-bot connection are unrelated, so this
      // points at the hosted bot's own Discord Application credentials
      // (Settings -> Discord Bot, see config.js's comment on
      // discordHostedBotOAuthClientId), not Settings -> Discord OAuth.
      return signedOutPage(req, res, 200, "notSetUp", "hosted_bot_oauth_not_configured", "Connecting to the hosted bot isn't configured for this console yet. Go to Settings -> Discord Bot and fill in a Discord Application's Client ID, Client Secret, and Redirect URI for the hosted bot connection, then try connecting to the hosted bot again.");
    }
    // PKCE + server-side pending-state record: mirrors console-login's own
    // oauthPendingStates.issue() -> { state, challenge } on a second,
    // independent createPendingStateStore() instance scoped to this flow. The
    // state cookie below is the double-submit-cookie half of the defense; PKCE
    // and the cookie are complementary, not alternatives.
    const pendingState = hostedBotOAuthPendingStates.issue();
    if (!pendingState) {
      audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/oauth/start"), "hosted-bot.oauth.start", { ok: false, reason: "too_many_pending" });
      return json(res, 429, { error: "Too many hosted-bot connection attempts in progress. Try again in a moment." });
    }
    const { state: oauthState, challenge } = pendingState;
    res.setHeader("Set-Cookie", hostedBotOAuthStateCookie(oauthState));
    const authorizeUrl = buildAuthorizeUrl({ clientId: config.discordHostedBotOAuthClientId, redirectUri: config.discordHostedBotOAuthRedirectUri, state: oauthState, codeChallenge: challenge });
    res.writeHead(302, { Location: authorizeUrl });
    res.end();
    audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/oauth/start"), "hosted-bot.oauth.start", { ok: true });
    return;
  }

  if (path === "/api/integrations/discord/hosted-bot/oauth/callback" && req.method === "GET") {
    // Same fail-closed, cheapest-check-first gate as /start above: a console
    // that has since flipped away from "hosted" (or never opted in) must not
    // exchange a code or fetch owned guilds, even if it reached this callback
    // with a valid state.
    const botSettingsState = readDiscordBotSettingsState(config);
    if (botSettingsState.deploymentChoice !== "hosted") {
      audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/oauth/callback"), "hosted-bot.oauth.callback", { ok: false, reason: "not_hosted_choice" });
      // Same reasoning as /oauth/start above: this is a top-level browser
      // navigation target, so its failure response is HTML, not bare JSON.
      return signedOutPage(req, res, 403, "notTurnedOn", "not_hosted_choice", "This console isn't configured for the hosted bot.");
    }
    const callbackUrl = new URL(req.url || "", "http://localhost");
    const code = callbackUrl.searchParams.get("code") || "";
    const oauthState = callbackUrl.searchParams.get("state") || "";
    const cookieState = parseCookies(req.headers.cookie || "").get("hosted_bot_oauth_state") || "";
    // consume() does its own constant-time state/cookie comparison
    // internally (createPendingStateStore, oauth.js) -- same store this
    // flow's own /start above issued into, PKCE verifier included.
    const consumedState = hostedBotOAuthPendingStates.consume(oauthState, cookieState);
    if (!consumedState.ok) {
      // Clear the state cookie here too: the state has been consumed or
      // rejected either way, so leaving the cookie in the browser for its
      // remaining Max-Age serves no purpose.
      res.setHeader("Set-Cookie", clearHostedBotOAuthStateCookie());
      audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/oauth/callback"), "hosted-bot.oauth.callback", { ok: false, reason: consumedState.reason });
      return signedOutPage(req, res, 400, "requestExpired", safeLogText(consumedState.reason || "state_rejected", 60), "This request was invalid or expired. Go back to Settings and try connecting to the hosted bot again.");
    }
    let token;
    let owned;
    try {
      token = await exchangeDiscordAuthCode({
        code,
        redirectUri: config.discordHostedBotOAuthRedirectUri,
        clientId: config.discordHostedBotOAuthClientId,
        clientSecret: config.discordHostedBotOAuthClientSecret,
        codeVerifier: consumedState.verifier,
        apiBaseUrl: config.discordOAuthApiBaseUrl
      });
      owned = await fetchOwnedDiscordGuilds({ accessToken: token.access_token, apiBaseUrl: config.discordOAuthApiBaseUrl });
    } catch (error) {
      // The state was consumed to reach this catch block, so only the cookie
      // remains to clear.
      res.setHeader("Set-Cookie", clearHostedBotOAuthStateCookie());
      audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/oauth/callback"), "hosted-bot.oauth.callback", { ok: false, reason: error.code || "oauth_error" });
      return signedOutPage(req, res, 400, "connectFailed", safeLogText(error.code || "oauth_error", 60), "Connecting to Discord failed. Go back to Settings and try again.");
    }
    const pending = hostedBotPendingRegistrations.issue({
      accessToken: token.access_token,
      ownedGuildIds: owned.guilds.map((g) => g.id),
      userId: owned.userId
    });
    if (!pending) {
      // Clear the state cookie, as above.
      res.setHeader("Set-Cookie", clearHostedBotOAuthStateCookie());
      audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/oauth/callback"), "hosted-bot.oauth.callback", { ok: false, reason: "too_many_pending" });
      return signedOutPage(req, res, 429, "busy", "too_many_pending", "Too many connection attempts in progress. Try again in a moment.");
    }
    res.setHeader("Set-Cookie", [hostedBotRegistrationHandleCookie(pending.handle, config.secureCookies), clearHostedBotOAuthStateCookie()]);
    audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/oauth/callback"), "hosted-bot.oauth.callback", { ok: true, ownedGuildCount: owned.guilds.length });
    return html(res, 200, hostedBotOAuthReturnPage(owned.guilds), { ...inlineScriptHeaders(HOSTED_BOT_OAUTH_RETURN_SCRIPT), "cache-control": "no-store" });
  }

  if (path === "/api/integrations/discord/hosted-bot/register" && req.method === "POST") {
    // Refused first (right after the owner gate), before anything else runs:
    // this console has no hosted bot service set up, so there is nothing to
    // register with and no request may go out.
    if (!hostedRegisterConfigured(config)) return refuseHostedServiceNotConfigured(req, res, "hosted-bot.register");
    // Fail-closed, cheapest check first: never do any work -- reading
    // cookies, consuming the pending registration, or calling out to
    // mentat-backend -- unless this console has opted into the hosted
    // deployment. An owner-tier session on a self-hosted console
    // (deploymentChoice !== "hosted") is rejected here, before anything else
    // runs.
    const botSettingsState = readDiscordBotSettingsState(config);
    if (botSettingsState.deploymentChoice !== "hosted") {
      audit(config, req, "hosted-bot.register", { ok: false, reason: "not_hosted_choice" });
      return json(res, 403, { error: "This console isn't configured for the hosted bot." });
    }
    // One attempt at a time, shared with the auto-invite start: both enable the
    // adapter, mint and share its token, and undo that when they fail, so a second
    // request must not run while one is in progress (a double click, a second tab).
    // Cleared when the response ends, whichever way this handler returns or throws.
    if (hostedBotAutoInviteStartInFlight) {
      audit(config, req, "hosted-bot.register", { ok: false, reason: "already_starting" });
      return json(res, 409, { error: "A connection attempt is already in progress. Try again in a moment." });
    }
    if (hostedUnregister.busy()) {
      audit(config, req, "hosted-bot.register", { ok: false, reason: "removal_running" });
      return json(res, 409, { error: HOSTED_BOT_REMOVAL_RUNNING_MESSAGE });
    }
    hostedBotAutoInviteStartInFlight = true;
    res.once("close", () => { hostedBotAutoInviteStartInFlight = false; });
    // The registration handle is consumed from its own HttpOnly cookie, set
    // by the callback route above -- never trusted from the request body,
    // so a caller cannot claim someone else's completed OAuth round-trip by
    // guessing/supplying a handle value directly.
    const handleCookie = parseCookies(req.headers.cookie || "").get("hosted_bot_registration_handle") || "";
    const body = await readJson(req);
    const guildId = String(body.guildId || "");
    // Same https:// rule as /auto-invite/start: the adapter token goes out with
    // this URL. Checked before the pending registration is consumed, so a
    // rejected URL does not force a new Discord sign-in.
    const consoleUrl = String(body.consoleUrl || "");
    if (!isHttpsUrl(consoleUrl)) {
      audit(config, req, "hosted-bot.register", { ok: false, reason: "non_https_console_url" });
      return json(res, 400, { error: "Console URL must use https://." });
    }
    const consumed = hostedBotPendingRegistrations.consume(handleCookie, handleCookie);
    if (!consumed.ok) {
      // Clear the handle cookie here too: it is already used, expired, or
      // never matched a pending entry, so leaving it in the browser for its
      // remaining Max-Age serves no purpose.
      res.setHeader("Set-Cookie", clearHostedBotRegistrationHandleCookie(config.secureCookies));
      audit(config, req, "hosted-bot.register", { ok: false, reason: consumed.reason });
      return json(res, 400, { error: "Reconnecting to Discord to confirm this is still you -- go back to Settings and connect to the hosted bot again.", needsReauth: true });
    }
    // From here on, `consumed.ok` is true: the pending entry has been removed
    // from the store (single-use), so the handle cookie no longer refers to
    // anything live. Every remaining response path below clears it, as the
    // callback route above does with its own state cookie.
    if (!consumed.entry.ownedGuildIds.includes(guildId)) {
      res.setHeader("Set-Cookie", clearHostedBotRegistrationHandleCookie(config.secureCookies));
      audit(config, req, "hosted-bot.register", { ok: false, reason: "guild_not_owned" });
      return json(res, 403, { error: "Could not verify you own that Discord server -- please try connecting again." });
    }
    const keySupport = await hostedControlKeySupport();
    // Read again: the settings may have changed while the service was asked.
    const currentState = readDiscordBotSettingsState(config);
    if (currentState.deploymentChoice !== "hosted") {
      res.setHeader("Set-Cookie", clearHostedBotRegistrationHandleCookie(config.secureCookies));
      audit(config, req, "hosted-bot.register", { ok: false, reason: "not_hosted_choice" });
      return json(res, 403, { error: "This console isn't configured for the hosted bot." });
    }
    // The adapter is enabled, and its token minted, here: when the registration
    // is made, not when "Hosted Bot" was picked in the wizard. Nothing is
    // changed on the console by an attempt that never gets this far, and one
    // that fails below is undone like the auto-invite start does.
    const setup = { mintedToken: "", choiceChanged: false, previousChoice: currentState.deploymentChoice };
    const undoSetup = async (reason) => {
      const reverted = await revertHostedBotSetup(config, setup);
      if (reverted.disabled) audit(config, req, "settings.discord-bot.disabled", { reason });
    };
    if (!currentState.tokenConfigured) {
      let enabled;
      try {
        enabled = await applyDiscordBotEnableRequest(config, currentState.roleIds, { deploymentChoice: "hosted", byHostedSetup: true });
      } catch (error) {
        res.setHeader("Set-Cookie", clearHostedBotRegistrationHandleCookie(config.secureCookies));
        await undoSetup("register_enable_failed");
        throw error;
      }
      if (enabled.tokenMinted) setup.mintedToken = enabled.token;
      const { player, moderator, admin } = currentState.roleIds;
      audit(config, req, "settings.discord-bot.enable", { playerCount: player.length, moderatorCount: moderator.length, adminCount: admin.length, tokenMinted: enabled.tokenMinted });
    }
    const adapterToken = readDiscordAdapterTokenForHostedBot(config);
    if (!adapterToken) {
      res.setHeader("Set-Cookie", clearHostedBotRegistrationHandleCookie(config.secureCookies));
      audit(config, req, "hosted-bot.register", { ok: false, reason: "no_adapter_token" });
      await undoSetup("register_no_adapter_token");
      return json(res, 500, { error: "Could not prepare this console's adapter token." });
    }
    let controlKey, sharedWith;
    try {
      controlKey = keySupport === "send" ? await mintHostedControlKey(config, { registerUrl: config.mentatBackendRegisterUrl, consoleUrl, adapterToken, guildId }) : null;
      sharedWith = await recordHostedBotTokenShared(adapterToken);
    } catch (error) {
      res.setHeader("Set-Cookie", clearHostedBotRegistrationHandleCookie(config.secureCookies));
      audit(config, req, "hosted-bot.register", { ok: false, reason: controlKey === undefined ? "control_key_not_saved" : "token_share_not_recorded" });
      if (controlKey) await dropHostedControlKey(config, controlKey.ref);
      await undoSetup("register_token_share_not_recorded");
      if (error.code === "TOKEN_REPLACED") return json(res, 409, { error: HOSTED_BOT_TOKEN_CHANGED_MESSAGE });
      throw error;
    }
    let mentatResponse, mentatAnswer;
    try {
      // fetchJsonWithTimeoutAndRetry() keeps the request's abort bound alive
      // until the body is read;
      // fetchWithTimeoutAndRetry() alone clears its timer once headers
      // resolve, leaving the body read unbounded.
      ({ response: mentatResponse, json: mentatAnswer } = await fetchJsonWithTimeoutAndRetry(
        config.mentatBackendRegisterUrl,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            guildId,
            discordAccessToken: consumed.entry.accessToken,
            // Reachability is mentat's responsibility
            // (verifyAndRegisterConsole); Core checks the scheme above and
            // forwards the value verbatim.
            consoleUrl,
            adapterToken,
            ...(controlKey ? { controlKey: controlKey.key } : {})
          })
        },
        { timeoutMs: 15000 }
      ));
    } catch {
      res.setHeader("Set-Cookie", clearHostedBotRegistrationHandleCookie(config.secureCookies));
      audit(config, req, "hosted-bot.register", { ok: false, reason: "mentat_unreachable" });
      const revoked = await revokeAfterUnconfirmedAttempt(req);
      return json(res, 502, { error: revoked.tokenReplaced
        ? `Couldn't reach the hosted bot service. ${hostedTokenReplacedMessage(revoked)}`
        : "Couldn't reach the hosted bot service. Your console's own settings are unaffected -- try again in a moment." });
    }
    if (!mentatResponse.ok) {
      res.setHeader("Set-Cookie", clearHostedBotRegistrationHandleCookie(config.secureCookies));
      audit(config, req, "hosted-bot.register", { ok: false, reason: "mentat_rejected", status: mentatResponse.status });
      // Refused, so the service does not hold the key. After a server error or no
      // answer at all it may: the key then stays pending beside that of an existing
      // connection. Without one, the revoke below ends the attempt and its key.
      if (controlKey && mentatResponse.status < 500) await dropHostedControlKey(config, controlKey.ref);
      const revoked = await revokeAfterUnconfirmedAttempt(req);
      return json(res, 502, { error: `Could not verify you own that Discord server -- please try connecting again.${revoked.tokenReplaced ? ` ${hostedTokenReplacedMessage(revoked)}` : ""}` });
    }
    // Persist which guild this console is now connected to, so "Connected to
    // hosted bot for {name}" survives a page reload. guildId is already
    // OAuth-verified (checked against consumed.entry.ownedGuildIds above);
    // guildName is a caller-supplied display label only, never used for
    // authorization (see persistHostedBotConnectedGuild's own comment).
    // An older service connects without taking the control key. An answer that
    // could not be read does not say, so the key then stays pending.
    const keyTaken = mentatAnswer?.controlKeyAccepted === true;
    if (controlKey && mentatAnswer && !keyTaken) await dropHostedControlKey(config, controlKey.ref);
    const connected = await persistHostedBotConnectedGuild(config, { guildId, guildName: body.guildName, controlKeyRef: keyTaken ? controlKey?.ref : undefined, sharedWith });
    res.setHeader("Set-Cookie", clearHostedBotRegistrationHandleCookie(config.secureCookies));
    if (connected.reason === "token_replaced") {
      // The service has just registered a token that no longer works here.
      audit(config, req, "hosted-bot.register", { ok: false, reason: connected.reason });
      hostedUnregister.kick({ guildId });
      return json(res, 409, { error: HOSTED_BOT_TOKEN_CHANGED_MESSAGE });
    }
    hostedBotAttemptOver();
    audit(config, req, "hosted-bot.register", { ok: true, guildId, ...(controlKey ? { control: keyTaken ? connected.controlKey : mentatAnswer ? "none" : "unknown" } : keySupport === "unsupported" ? { control: keySupport } : {}) });
    await sendRolesAfterConnecting(req);
    return json(res, 200, { ok: true });
  }

  // ---- Hosted-bot fully-automated auto-invite ----
  // Dispatched here, alongside the hosted-bot registration routes above; both
  // flows coexist.
  if (path === "/api/integrations/discord/hosted-bot/auto-invite/start" && req.method === "POST") {
    // Refused before the body is read, the adapter is enabled or any other
    // work is done: without the hosted bot service's endpoints this flow
    // cannot run, and nothing may be changed or sent.
    if (!hostedAutoInviteStartConfigured(config)) return refuseHostedServiceNotConfigured(req, res, "hosted-bot.auto-invite.start");
    const body = await readJson(req);
    const consoleUrl = String(body.consoleUrl || "");

    // consoleUrl is validated as well-formed https:// BEFORE it is sent
    // onward; the second validation point (mentat-link's bounce page) is
    // defense-in-depth, not a substitute for this one.
    let parsedConsoleUrl;
    try {
      parsedConsoleUrl = new URL(consoleUrl);
    } catch {
      audit(config, req, "hosted-bot.auto-invite.start", { ok: false, reason: "invalid_console_url" });
      return json(res, 400, { error: "Console URL must be a valid URL." });
    }
    if (parsedConsoleUrl.protocol !== "https:") {
      audit(config, req, "hosted-bot.auto-invite.start", { ok: false, reason: "non_https_console_url" });
      return json(res, 400, { error: "Console URL must use https://." });
    }

    // Silently enables the adapter: mints the adapter token and opts into the
    // hosted deployment choice if this console has not already, using the same
    // mechanism as the wizard's own step 1.
    // One attempt at a time: a failed attempt undoes its own setup below, which
    // must not pull the adapter out from under a second attempt.
    if (hostedBotAutoInviteStartInFlight) {
      audit(config, req, "hosted-bot.auto-invite.start", { ok: false, reason: "already_starting" });
      return json(res, 409, { error: "A connection attempt is already starting. Try again in a moment." });
    }
    if (hostedUnregister.busy()) {
      audit(config, req, "hosted-bot.auto-invite.start", { ok: false, reason: "removal_running" });
      return json(res, 409, { error: HOSTED_BOT_REMOVAL_RUNNING_MESSAGE });
    }
    hostedBotAutoInviteStartInFlight = true;
    try {
      return await startHostedBotAutoInvite(req, res, consoleUrl);
    } finally {
      hostedBotAutoInviteStartInFlight = false;
    }
  }

  async function startHostedBotAutoInvite(req, res, consoleUrl) {
    const keySupport = await hostedControlKeySupport();
    const currentState = readDiscordBotSettingsState(config);
    // What this attempt changes, so that a failure can put it back.
    const setup = { mintedToken: "", choiceChanged: false, previousChoice: currentState.deploymentChoice };
    let controlKey, sharedWith;
    const undoSetup = async () => {
      const reverted = await revertHostedBotSetup(config, setup);
      const detail = { reason: "auto_invite_start_failed" };
      if (reverted.disabled) audit(config, req, "settings.discord-bot.disabled", detail);
      if (reverted.choiceRestored) audit(config, req, "settings.discord-bot.choice-updated", { ...detail, deploymentChoice: setup.previousChoice });
    };
    const fail = async (status, error, detail) => {
      audit(config, req, "hosted-bot.auto-invite.start", { ok: false, ...detail });
      // Nobody can confirm an attempt that never reached the consent screen.
      if (controlKey) await dropHostedControlKey(config, controlKey.ref);
      await undoSetup();
      // A token this attempt did not mint, but may have sent, is still in force.
      const revoked = await revokeAfterUnconfirmedAttempt(req);
      return json(res, status, { error: revoked.tokenReplaced ? `${error} ${hostedTokenReplacedMessage(revoked)}` : error });
    };

    if (currentState.deploymentChoice !== "hosted") {
      await setDeploymentChoice(config, "hosted");
      setup.choiceChanged = true;
      audit(config, req, "settings.discord-bot.choice-updated", { deploymentChoice: "hosted" });
    }
    if (!currentState.tokenConfigured) {
      // tokenConfigured and role-ID configuration are independent env vars:
      // an operator can have role IDs set in .env (a supported legacy path,
      // see discordRoleMappingFromEnv()) without ever having minted a
      // hosted-bot adapter token. A bare {} here would overwrite all 3 role-ID
      // env keys with empty strings inside applyDiscordBotEnableRequest() and
      // destroy that mapping, so the real current values are forwarded, as the
      // /api/settings/discord-bot/enable route above does.
      let enabled;
      try {
        // byHostedSetup: this enable is the hosted setup's own, so a failed attempt may undo it.
        enabled = await applyDiscordBotEnableRequest(config, currentState.roleIds, { byHostedSetup: true });
      } catch (error) {
        await undoSetup();
        throw error;
      }
      if (enabled.tokenMinted) setup.mintedToken = enabled.token;
      const { player, moderator, admin } = currentState.roleIds;
      audit(config, req, "settings.discord-bot.enable", { playerCount: player.length, moderatorCount: moderator.length, adminCount: admin.length, tokenMinted: enabled.tokenMinted });
    }
    const adapterToken = readDiscordAdapterTokenForHostedBot(config);
    if (!adapterToken) {
      return fail(500, "Could not prepare this console's adapter token.", { reason: "no_adapter_token" });
    }

    // Nothing is sent unless the share is on record first.
    try {
      controlKey = keySupport === "send" ? await mintHostedControlKey(config, { registerUrl: config.mentatLinkAutoInviteStartUrl, consoleUrl, adapterToken }) : null;
      sharedWith = await recordHostedBotTokenShared(adapterToken);
    } catch (error) {
      audit(config, req, "hosted-bot.auto-invite.start", { ok: false, reason: controlKey === undefined ? "control_key_not_saved" : "token_share_not_recorded" });
      if (controlKey) await dropHostedControlKey(config, controlKey.ref);
      await undoSetup();
      if (error.code === "TOKEN_REPLACED") return json(res, 409, { error: HOSTED_BOT_TOKEN_CHANGED_MESSAGE });
      throw error;
    }
    // Calls mentat-LINK's proxy (not mentat-backend directly, unlike
    // /register above) -- mentat-link's proxyRequest() attaches the
    // X-Mentat-Proxy-Secret hop-auth header automatically; Core itself
    // never needs to hold MENTAT_PROXY_SHARED_SECRET.
    let mentatLinkResponse, mentatLinkJson;
    try {
      // fetchJsonWithTimeoutAndRetry(), not fetchWithTimeoutAndRetry()
      // followed by a later .json(): the abort bound must stay live for the
      // body read (see the /register call site above).
      ({ response: mentatLinkResponse, json: mentatLinkJson } = await fetchJsonWithTimeoutAndRetry(
        config.mentatLinkAutoInviteStartUrl,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ consoleUrl, adapterToken, ...(controlKey ? { controlKey: controlKey.key } : {}) })
        },
        { timeoutMs: 15000 }
      ));
    } catch {
      return fail(502, "Couldn't reach the hosted bot service. Try again in a moment.", { reason: "mentat_unreachable" });
    }
    if (!mentatLinkResponse.ok) {
      return fail(502, "Could not start the connection. Try again in a moment.", { reason: "mentat_rejected", status: mentatLinkResponse.status });
    }
    const mentatState = String(mentatLinkJson?.state || "");
    if (!mentatState) {
      return fail(502, "Could not start the connection. Try again in a moment.", { reason: "mentat_bad_response" });
    }

    // Records mentat's OWN state value as Core's pending entry -- see
    // autoInvite.js's own createAutoInvitePendingStateStore() comment for
    // why this store's issue() takes the state as input rather than
    // minting a second, unrelated value.
    const pendingState = hostedBotAutoInvitePendingStates.issue(mentatState);
    if (!pendingState) {
      return fail(429, "Too many connection attempts in progress. Try again in a moment.", { reason: "too_many_pending" });
    }
    rememberAttemptToken(controlKeyRef("state", mentatState), sharedWith);
    // The key counts once the owner has confirmed this attempt, so it is kept
    // under the attempt's state. An older service does not take it.
    if (controlKey && mentatLinkJson.controlKeyAccepted === true) await followHostedControlKey(config, controlKey.ref, controlKeyRef("state", mentatState));
    else if (controlKey) await dropHostedControlKey(config, controlKey.ref);
    // Replaced or deleted while the service was asked. The invite is not opened, so nobody
    // can confirm it.
    if (tokenHash(readDiscordAdapterTokenForHostedBot(config)) !== sharedWith) {
      hostedBotAutoInvitePendingStates.consume(mentatState, mentatState);
      hostedUnregister.inviteReturned(controlKeyRef("state", mentatState), "");
      await dropHostedControlKey(config, controlKeyRef("state", mentatState));
      audit(config, req, "hosted-bot.auto-invite.start", { ok: false, reason: "token_replaced" });
      await undoSetup();
      return json(res, 409, { error: HOSTED_BOT_TOKEN_CHANGED_MESSAGE });
    }
    // The end of an earlier attempt may have stopped the time of this one.
    watchHostedBotAttempt();
    // The confirmation cookie of an earlier attempt would be taken for this one's.
    res.setHeader("Set-Cookie", [autoInviteStateCookie(mentatState, config.secureCookies), clearAutoInviteConfirmationIdCookie(config.secureCookies)]);
    const authorizeUrl = buildAutoInviteAuthorizeUrl({ redirectUri: config.autoInviteDiscordRedirectUri, state: mentatState, clientId: config.autoInviteDiscordClientId });
    audit(config, req, "hosted-bot.auto-invite.start", { ok: true, ...(keySupport === "unsupported" ? { control: keySupport } : {}) });
    return json(res, 200, { authorizeUrl });
  }

  if (path === "/api/integrations/discord/hosted-bot/auto-invite/complete" && req.method === "GET") {
    // Reached via a normal top-level browser navigation FROM mentat-link's
    // signed bounce page (a client-side window.location assignment, not a
    // direct Discord redirect) -- see mentat-link's js/auto-invite-return.js
    // and mentat's signedRedirect.js for the upstream signing/verification
    // this route's own inputs already passed through before arriving here.
    const completeUrl = new URL(req.url || "", "http://localhost");
    const state = completeUrl.searchParams.get("state") || "";
    const ok = completeUrl.searchParams.get("ok") === "true";
    const guildName = completeUrl.searchParams.get("guildName") || "";
    const reason = completeUrl.searchParams.get("reason") || "";
    const reclaimed = completeUrl.searchParams.get("reclaimed") === "true";
    // confirmationId is passed on to the frontend so it can poll
    // /api/integrations/discord/hosted-bot/auto-invite/confirmation-status.
    const confirmationId = completeUrl.searchParams.get("confirmationId") || "";
    const cookieState = parseCookies(req.headers.cookie || "").get("auto_invite_state") || "";

    const consumed = hostedBotAutoInvitePendingStates.consume(state, cookieState);
    // Also when the attempt has ended here: the owner can still confirm it there. The state
    // is known only to the browser that got it, and names an invite of this console.
    if (state) hostedUnregister.inviteReturned(controlKeyRef("state", state), ok ? confirmationId : "");
    if (!consumed.ok) {
      res.setHeader("Set-Cookie", clearAutoInviteStateCookie(config.secureCookies));
      audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/complete"), "hosted-bot.auto-invite.complete", { ok: false, reason: consumed.reason });
      return html(res, 400, autoInviteCompletePage({ ok: false, reason: "expired" }), inlineScriptHeaders(AUTO_INVITE_COMPLETE_SCRIPT));
    }

    // ok:true here means "a connection request was staged and the verified
    // owner has been notified" (the signed redirect fires at staging time, not
    // after the owner confirms), NOT "the guild is connected."
    // persistHostedBotConnectedGuild() is deliberately NOT called on this
    // path; the local display cache is only updated once the
    // confirmation-status poll observes the owner clicking Confirm. This
    // route only shows the operator the "waiting" state and hands
    // confirmationId to the frontend so it can start that poll.
    // The confirmation-status route below has no CSRF protection beyond a
    // valid session: an attacker who knows or stages a confirmationId could
    // otherwise trick a logged-in operator's browser (asc_session is
    // SameSite=Lax, which rides along on a cross-site top-level navigation)
    // into polling with an UNRELATED confirmationId and persisting a wrong
    // guild's connection. So, as with auto_invite_state above, a
    // double-submit cookie is set ONLY here, when the browser has just
    // legitimately received this exact confirmationId, and confirmation-status
    // requires the presented value to match it.
    const cookiesToSet = [clearAutoInviteStateCookie(config.secureCookies)];
    if (ok && confirmationId) cookiesToSet.push(autoInviteConfirmationIdCookie(confirmationId, config.secureCookies));
    res.setHeader("Set-Cookie", cookiesToSet);
    audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/complete"), "hosted-bot.auto-invite.complete", { ok, reason: ok ? undefined : reason, reclaimed });
    if (ok && confirmationId) {
      rememberAttemptToken(controlKeyRef("confirmation", confirmationId), hostedAttemptTokens.get(controlKeyRef("state", state)));
      await followHostedControlKey(config, controlKeyRef("state", state), controlKeyRef("confirmation", confirmationId), confirmationId);
    } else if (!ok) await dropHostedControlKey(config, controlKeyRef("state", state));
    // The wait for the owner's confirmation starts here.
    if (ok) watchHostedBotAttempt();
    if (ok) watchHostedInvites();
    else await revokeAfterUnconfirmedAttempt(sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/complete"), hostedAttemptTokens.get(controlKeyRef("state", state)));
    return html(res, 200, autoInviteCompletePage({ ok, guildName, reason, reclaimed, confirmationId }), inlineScriptHeaders(AUTO_INVITE_COMPLETE_SCRIPT));
  }

  // The completion signal: without it Core would never learn that the Discord
  // owner confirmed a pending connection. The frontend's bounded polling loop
  // calls this repeatedly while it shows "waiting for owner", and it forwards
  // to mentat-link's own /confirmation-status proxy (no
  // MENTAT_PROXY_SHARED_SECRET on Core's side, as for /auto-invite/start above).
  if (path === "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status" && req.method === "GET") {
    // Refused before the cookie check, like the other hosted routes: with no
    // status endpoint set there is nothing to poll.
    if (!hostedConfirmationStatusConfigured(config)) return refuseHostedServiceNotConfigured(sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status"), res, "hosted-bot.auto-invite.confirmation-status");
    const confirmationId = String(url.searchParams.get("confirmationId") || "");
    if (!confirmationId) {
      return json(res, 400, { error: "confirmationId is required" });
    }
    // Double-submit cookie check, like /auto-invite/complete's state cookie: a
    // valid session alone is not enough to trust a caller-supplied
    // confirmationId, since persisting the wrong guild has a real (if narrow)
    // blast radius. Only /complete sets this cookie, and only for the
    // confirmationId this browser just received.
    const cookieConfirmationId = parseCookies(req.headers.cookie || "").get("auto_invite_confirmation_id") || "";
    if (!cookieConfirmationId || !constantTimeStringEqual(confirmationId, cookieConfirmationId)) {
      audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status"), "hosted-bot.auto-invite.confirmation-status", { ok: false, reason: "confirmation_id_cookie_mismatch" });
      return json(res, 403, { error: "This connection request could not be verified. Start over from the settings page." });
    }
    let mentatLinkResponse, statusBody;
    try {
      // See the /register call site above for why this is
      // fetchJsonWithTimeoutAndRetry().
      ({ response: mentatLinkResponse, json: statusBody } = await fetchJsonWithTimeoutAndRetry(
        `${config.mentatLinkConfirmationStatusUrl}?confirmationId=${encodeURIComponent(confirmationId)}`,
        { method: "GET" },
        { timeoutMs: 15000 }
      ));
    } catch {
      audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status"), "hosted-bot.auto-invite.confirmation-status", { ok: false, reason: "mentat_unreachable" });
      return json(res, 502, { error: "Couldn't reach the hosted bot service. Try again in a moment." });
    }
    if (!mentatLinkResponse.ok) {
      audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status"), "hosted-bot.auto-invite.confirmation-status", { ok: false, reason: "mentat_rejected", status: mentatLinkResponse.status });
      return json(res, 502, { error: "Could not check the connection status. Try again in a moment." });
    }
    let status = String(statusBody?.status || "not_found");
    // While a connection is being ended nothing is recorded; the next poll does it.
    if (status === "confirmed" && hostedUnregister.busy()) status = "pending";
    // On "confirmed", persist the connection locally. This is the only place
    // in the auto-invite flow that does.
    if (status === "confirmed") {
      const guildId = String(statusBody?.guildId || "");
      const guildName = String(statusBody?.guildName || "");
      // POST /register above takes guildId from Core's own OAuth-verified
      // owned-guild list, a Discord snowflake by construction. This route
      // takes it from an inbound response Core does not independently verify
      // (there is no shared secret with mentat-link on Core's side), so it is
      // checked here: an unvalidated string would reach the same
      // .env-write/shell-source path that guildName is already sanitized for.
      // DISCORD_SNOWFLAKE_RE is used rather than validateDiscordRoleIds(),
      // which accepts a comma-separated list and would let "111...,222..."
      // through as a single guildId.
      if (guildId && DISCORD_SNOWFLAKE_RE.test(guildId)) {
        const recorded = await confirmHostedBotConnection(config, { guildId, guildName, controlKeyRef: controlKeyRef("confirmation", confirmationId), sharedWith: attemptTokenHash(confirmationId, guildId) });
        if (recorded.reason === "token_replaced") {
          audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status"), "hosted-bot.auto-invite.confirmation-status", { ok: false, reason: recorded.reason });
          hostedUnregister.kick({ confirmationId });
          // Tells the page that the attempt is over, so it offers to start again.
          status = "timed_out";
        } else if (recorded.controlKey !== "kept") { // "kept": an earlier poll recorded it
          hostedBotAttemptOver();
          await sendRolesAfterConnecting(sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status"));
        }
      } else if (guildId) {
        audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status"), "hosted-bot.auto-invite.confirmation-status", { ok: false, reason: "invalid_guild_id_from_mentat" });
      }
    }
    audit(config, sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status"), "hosted-bot.auto-invite.confirmation-status", { ok: true, status });
    // "pending" and "not_found" (also the default for an unreadable answer) do
    // not say the attempt is over.
    if (HOSTED_BOT_ENDED_UNCONFIRMED.has(status)) {
      const sharedWith = attemptTokenHash(confirmationId);
      await dropHostedControlKey(config, controlKeyRef("confirmation", confirmationId));
      await revokeAfterUnconfirmedAttempt(sanitizedUrl(req, "/api/integrations/discord/hosted-bot/auto-invite/confirmation-status"), sharedWith);
    }
    return json(res, 200, { status, guildName: status === "confirmed" ? String(statusBody?.guildName || "") : undefined });
  }

  // The page's own report that an attempt ended without an answer from the
  // hosted service: the Discord window was closed before it came back, or the
  // wait for the owner's confirmation ran out. The console's own time limit
  // (watchHostedBotAttempt) would end it too, but only minutes later and
  // without the page knowing. Replaces the shared token like any other
  // unconfirmed end, and does nothing once a connection is confirmed.
  if (path === "/api/integrations/discord/hosted-bot/auto-invite/abandon" && req.method === "POST") {
    if (hostedBotAutoInviteStartInFlight) {
      audit(config, req, "hosted-bot.auto-invite.abandon", { ok: false, reason: "already_starting" });
      return json(res, 409, { error: "A connection attempt is still starting. Try again in a moment." });
    }
    if (hostedUnregister.busy()) {
      audit(config, req, "hosted-bot.auto-invite.abandon", { ok: false, reason: "removal_running" });
      return json(res, 409, { error: HOSTED_BOT_REMOVAL_RUNNING_MESSAGE });
    }
    // Only the browser that started the attempt may end it: it holds the state cookie until the
    // Discord window returns and the confirmation cookie after. A caller with neither (an API key,
    // a second browser, a script) could otherwise replace the token and switch the adapter off in
    // the middle of another operator's pending attempt.
    const attemptCookies = parseCookies(req.headers.cookie || "");
    const stateCookie = attemptCookies.get("auto_invite_state") || "";
    const inDiscord = hostedBotAutoInvitePendingStates.has(stateCookie);
    // While the Discord window is open, a confirmation cookie belongs to an earlier attempt.
    const confirmationId = inDiscord ? "" : attemptCookies.get("auto_invite_confirmation_id") || "";
    if (!confirmationId && !inDiscord) {
      audit(config, req, "hosted-bot.auto-invite.abandon", { ok: false, reason: "no_attempt" });
      return json(res, 409, { error: "No connection attempt is in progress from this browser, so there is nothing to end here." });
    }
    // The page may give up while the owner has in fact confirmed on the hosted side and the
    // console has not polled yet (the grace after the popup closes, a throttled tab). Ask
    // the hosted service first, with the confirmation id this browser was given, and never
    // replace a token that a confirmed connection is using.
    let stillWaiting = false;
    let gone = false;
    const askedAt = Date.now();
    if (confirmationId && hostedConfirmationStatusConfigured(config)) {
      const hosted = await readHostedConfirmationStatus(confirmationId);
      stillWaiting = hosted.status === "pending";
      gone = hosted.status === "not_found";
      if (!hosted.reachable) {
        // Unknown is not "not confirmed": leave everything as it is. The console's own time
        // limit ends a dead attempt, and the page says so.
        audit(config, req, "hosted-bot.auto-invite.abandon", { ok: true, replaced: false, disabled: false, reason: "status_unreachable" });
        return json(res, 200, { ok: true, tokenReplaced: false, disabled: false, unverified: true });
      }
      if (hosted.status === "confirmed") {
        // Confirmed, but without a guild id this console can use: it cannot record the connection,
        // and the token may belong to a real one. Not "not confirmed" either, so change nothing.
        if (!hosted.guildId || !DISCORD_SNOWFLAKE_RE.test(hosted.guildId)) {
          audit(config, req, "hosted-bot.auto-invite.abandon", { ok: true, replaced: false, disabled: false, reason: "confirmed_without_usable_guild" });
          return json(res, 200, { ok: true, tokenReplaced: false, disabled: false, unverified: true });
        }
        const recorded = await confirmHostedBotConnection(config, { guildId: hosted.guildId, guildName: hosted.guildName, controlKeyRef: controlKeyRef("confirmation", confirmationId), sharedWith: attemptTokenHash(confirmationId, hosted.guildId) });
        if (recorded.reason !== "token_replaced") {
          hostedBotAttemptOver();
          audit(config, req, "hosted-bot.auto-invite.abandon", { ok: true, replaced: false, disabled: false, reason: "already_confirmed" });
          if (recorded.controlKey !== "kept") await sendRolesAfterConnecting(req);
          return json(res, 200, { ok: true, tokenReplaced: false, disabled: false, confirmed: true });
        }
        hostedUnregister.kick({ confirmationId });
      }
    }
    const attempt = inDiscord ? controlKeyRef("state", stateCookie) : controlKeyRef("confirmation", confirmationId);
    const sharedWith = inDiscord ? hostedAttemptTokens.get(attempt) : attemptTokenHash(confirmationId);
    // Abandoned while the service said that it still waits: a replaced invite is then not
    // taken for one that may have been confirmed.
    if (stillWaiting) await hostedInviteHeard(config, attempt, askedAt);
    if (gone) await hostedInviteGone(config, attempt);
    // With a server connected the token stays, but this attempt is over all the same.
    await endHostedInvites(config, attempt);
    const { tokenReplaced, disabled } = await revokeAfterUnconfirmedAttempt(req, sharedWith);
    // The attempt is over: a Discord window that returns later must not complete it.
    if (stateCookie) hostedBotAutoInvitePendingStates.consume(stateCookie, stateCookie);
    hostedBotAttemptOver();
    res.setHeader("Set-Cookie", [clearAutoInviteConfirmationIdCookie(config.secureCookies), clearAutoInviteStateCookie(config.secureCookies)]);
    // The audit log redacts any field named after a token, hence "replaced".
    audit(config, req, "hosted-bot.auto-invite.abandon", { ok: true, replaced: tokenReplaced, disabled });
    return json(res, 200, { ok: true, tokenReplaced, disabled });
  }

  // What the hosted bot service holds for this console's server, by a request
  // signed with the control key (hostedRegistration.js), and how its roles compare
  // with the saved ones (hostedRoleSync.js). Every outcome is a 200 with a state;
  // the page words it.
  if (path === "/api/integrations/discord/hosted-bot/registration" && req.method === "GET") {
    const auditReq = sanitizedUrl(req, path);
    // A GET has no CSRF check, and the service limits how often it answers.
    if (isCrossSiteNavigation(req)) {
      audit(config, auditReq, "hosted-bot.registration.read", { ok: false, reason: "cross_site_navigation" });
      return json(res, 403, { error: "Open this from the console's Settings page." });
    }
    const { keyState, ...answer } = await hostedRoleSync.readRegistration();
    if (answer.state !== "off" && answer.state !== "not_connected") {
      audit(config, auditReq, "hosted-bot.registration.read", {
        ok: answer.state === "confirmed", state: answer.state,
        ...(answer.reason ? { reason: answer.reason } : {}), ...(keyState ? { control: keyState } : {})
      });
    }
    return json(res, 200, answer, { "cache-control": "no-store" });
  }
  if (path === "/api/integrations/discord/hosted-bot/roles/sync" && req.method === "POST") {
    return json(res, 200, { roleSync: await hostedRoleSync.push("retry", req) }, { "cache-control": "no-store" });
  }
  // A removal that the service has not confirmed: try it now, or stop trying. The second
  // also takes away the message about a finished one.
  if ((path === "/api/integrations/discord/hosted-bot/unregister/retry" || path === "/api/integrations/discord/hosted-bot/unregister/forget") && req.method === "POST") {
    const id = String((await readJson(req))?.id || "");
    let found;
    if (path.endsWith("/retry")) {
      found = await hostedUnregister.retryNow(id, req);
    } else {
      found = hostedUnregister.forget(id);
      if (found?.stopped) audit(config, req, "hosted-bot.unregister", { ok: false, source: "owner", trigger: found.trigger, state: "local_only" });
    }
    if (!found) return json(res, 404, { error: "This removal is no longer open. Reload the page." });
    if (found === "connecting") return json(res, 409, { error: "A server is just being connected. Try again when that has finished." });
    return json(res, 200, { hostedBotRemovals: readDiscordBotSettingsState(config).hostedBotRemovals }, { "cache-control": "no-store" });
  }

  if (path === "/api/settings" && req.method === "POST") return writeConfig(req, res);
  if (path === "/api/settings") return json(res, 200, { ...(await setupState(remoteIpOf(req), { session: req.authSession })), ...(session?.tier === "owner" && !req.authApiKey ? { signInFaults: await signInFaultNotices() } : {}) });
  if (path === "/api/i18n/translate" && req.method === "POST") return handleI18nRoute({ req, res, path, url, config, auth, apiKeys, readJson, json });
  if (path === "/api/i18n/key" && req.method === "POST") {
    if (!applyMutationRateLimit(req, res, "i18n.key")) return;
    await handleI18nRoute({ req, res, path, url, config, auth, apiKeys, readJson, json });
    audit(config, req, "i18n.save-key", { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
    return;
  }
  if (path === "/api/i18n/key" && req.method === "DELETE") {
    if (!applyMutationRateLimit(req, res, "i18n.key")) return;
    await handleI18nRoute({ req, res, path, url, config, auth, apiKeys, readJson, json });
    audit(config, req, "i18n.delete-key", { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
    return;
  }
  if (path === "/api/i18n/settings" && req.method === "POST") {
    if (!applyMutationRateLimit(req, res, "i18n.settings")) return;
    await handleI18nRoute({ req, res, path, url, config, auth, apiKeys, readJson, json });
    audit(config, req, "i18n.settings", { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
    return;
  }
  if (path === "/api/i18n/sync-all" && req.method === "POST") {
    if (!applyMutationRateLimit(req, res, "i18n.sync-all")) return;
    await handleI18nRoute({ req, res, path, url, config, auth, apiKeys, readJson, json });
    audit(config, req, "i18n.sync-all", { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
    return;
  }
  if (path === "/api/i18n/suggestions" && req.method === "POST") {
    if (!applyMutationRateLimit(req, res, "i18n.suggestions")) return;
    await handleI18nRoute({ req, res, path, url, config, auth, apiKeys, readJson, json });
    audit(config, req, "i18n.suggestion", { ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
    return;
  }

  return json(res, 404, { error: "Not found" });
}

// Several addons or tabs polling the same summary share one database round
// trip; bridge calls that can change state start a new generation (see
// inFlightShare.js) so no request is answered with data older than its own write.
const bridgeReads = createInFlightShare();
const shareInFlight = (key, load) => bridgeReads.share(key, load);

function canTestAddons(session) {
  return !config.authDisabled && ["owner", "admin"].includes(session?.tier) && evaluate(session, "addons:testing");
}

async function addonTestingRoute(req, res, url) {
  if (req.authApiKey || !canTestAddons(req.authSession)) {
    return json(res, 403, { error: "Addon Testing requires an administrator browser session." });
  }
  const relative = url.pathname.slice("/api/addons/testing".length);
  const [, buildId, area] = relative.split("/");
  if (area === "bridge") {
    const key = `test:${req.authSession.id}`;
    const rate = bridgeRateLimiter.check(key);
    if (!rate.allowed) return json(res, 429, { error: `Bridge rate limit exceeded. Try again in ${rate.retryAfterSeconds}s.` });
    bridgeRateLimiter.record(key);
    const context = addonTesting.bridge(buildId);
    const body = await readJson(req);
    return dispatchAddonBridgeAction(req, res, context.id, body, String(body.action || ""), context);
  }
  if (req.method === "GET") return json(res, 200, addonTesting.publicState());
  if (!applyMutationRateLimit(req, res, "addons.testing")) return;

  let state;
  if (relative === "/build" && req.method === "POST") {
    if (req.headers["content-type"] !== "application/zip") return json(res, 415, { error: "Upload an addon ZIP file." });
    state = await addonTesting.upload((maxBytes) => {
      if (Number(req.headers["content-length"]) > maxBytes) {
        throw Object.assign(new Error("Addon ZIP exceeds the upload limit."), { statusCode: 413 });
      }
      return readRawBody(req, maxBytes);
    }, url.searchParams.get("build"));
  } else {
    const body = await readJson(req);
    if (relative === "") {
      if (typeof body.enabled !== "boolean") return json(res, 400, { error: "Enabled must be a boolean." });
      state = addonTesting.setEnabled(body.enabled);
    } else if (relative === "/approve") {
      state = addonTesting.approve(body.buildId, body.permissions);
    } else if (relative === "/rollback") {
      state = addonTesting.rollback(body.buildId);
    } else if (relative === "/preview") {
      const src = addonTesting.openPreview(body.buildId, req.authSession.id);
      return json(res, 200, { src }, { "cache-control": "no-store" });
    } else {
      state = addonTesting.remove(body.buildId);
    }
  }
  audit(config, req, "addons.testing", {
    operation: relative || "settings", enabled: state.enabled, id: state.current?.id,
    version: state.current?.version, sha256: state.current?.sha256
  });
  return json(res, 200, state);
}

async function addonBridgeRoute(req, res, path) {
  // The bridge authorizes against the installed addon's manifest, not the
  // caller, so a key could install an addon declaring `database: write` and
  // reach arbitrary SQL. `addons` is write-denied in apiKeyScopes.js; this is
  // the second lock, so relaxing that cannot silently reopen the path.
  if (req.authSession?.apiKeyId) {
    audit(config, req, "addons.bridge", { ok: false, reason: "api-key principal" });
    return json(res, 403, { error: "API keys cannot use the addon bridge. Use a browser session." });
  }
  const id = decodeURIComponent(path.split("/").at(-2));
  if (id === EDA_EXCHANGE_BOT_ADDON_ID && edaRetirement.retired) {
    audit(config, req, "addons.bridge", { id, ok: false, reason: "Addon retired; use native Market Bot" });
    return json(res, 410, { error: "EDA Exchange Bot has been retired. Use Exchange > Market Bot in the console." });
  }
  // Same trusted-proxy resolution as the login limiter -- otherwise every
  // addon-bridge caller behind a reverse proxy shares one rate-limit bucket
  // keyed to the proxy's own IP.
  const clientIp = remoteIpOf(req);
  const key = `${id}:${clientIp}`;
  const limit = bridgeRateLimiter.check(key);
  if (!limit.allowed) {
    return json(res, 429, { error: `Bridge rate limit exceeded. Try again in ${limit.retryAfterSeconds}s.` });
  }
  bridgeRateLimiter.record(key);
  const body = await readJson(req);
  const action = String(body.action || "").trim();
  const dispatch = () => dispatchAddonBridgeAction(req, res, id, body, action);
  if (bridgeActionStartsNewGeneration(action)) {
    bridgeReads.bump();
    try {
      return await dispatch();
    } finally {
      // A disconnected client does not cancel an in-flight database write.
      // Invalidate when the operation settles, including failed writes.
      bridgeReads.bump();
    }
  }
  return dispatch();
}

// The add-on must hold the permission, and so must the signed-in caller.
function bridgePermission(req, id, permission, authorizeAddon = null) {
  const addon = authorizeAddon ? authorizeAddon(permission) : assertInstalledAddonPermission(config, id, permission);
  assertBridgeCaller(req.authSession, permission);
  return addon;
}

const ADDON_TESTING_UNAVAILABLE = "This action is unavailable in Addon Testing.";

async function dispatchAddonBridgeAction(req, res, id, body, action, testContext = null) {
  if (testContext && !TEST_ADDON_ACTIONS.has(action)) return json(res, 403, { error: ADDON_TESTING_UNAVAILABLE });
  const authorize = (permission) => bridgePermission(req, id, permission, testContext?.authorize);
  const storageConfig = testContext?.storageConfig || config;
  const auditAction = testContext ? "addons.testing.bridge" : "addons.bridge";
  if (action === "leadership.players.list") {
    const addon = authorize("players:read");
    const result = await shareInFlight("addonLeadershipPlayers", () => duneDb.addonLeadershipPlayers(db));
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "players.summary.list") {
    const addon = authorize("players:read");
    const result = await shareInFlight("addonLeadershipPlayers", () => duneDb.addonLeadershipPlayers(db));
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "players.identity.list") {
    const addon = authorize("players:read");
    const result = await shareInFlight("addonPlayerIdentities", () => duneDb.addonPlayerIdentities(db));
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "players.progression.get") {
    const addon = authorize("players:read");
    const playerId = String(body.playerId || "").trim();
    if (!playerId) return json(res, 400, { error: "playerId is required." });
    const result = await duneDb.addonPlayerProgression(db, playerId, loadJourneyTagsData(config.repoRoot));
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, playerId, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "addon.storage.get" || action === "addon.storage.list" || action === "addon.storage.put" || action === "addon.storage.delete") {
    const addon = authorize("files:addon-data");
    const writeAction = action === "addon.storage.put" || action === "addon.storage.delete";
    if (writeAction && !applyMutationRateLimit(req, res, `${auditAction}:${id}:${action}`)) return;
    const result = action === "addon.storage.get"
      ? readAddonData(storageConfig, addon.id, body.key)
      : action === "addon.storage.list"
        ? listAddonData(storageConfig, addon.id, body)
        : action === "addon.storage.put"
          ? await writeAddonData(storageConfig, addon.id, body)
          : await deleteAddonData(storageConfig, addon.id, body);
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, key: String(body.key || ""), ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "rewards.deliver" || action === "rewards.status" || action === "rewards.list") {
    // These branches authorize against the installed addon, never a test build: refuse even if the action were ever added to TEST_ADDON_ACTIONS.
    if (testContext) return json(res, 403, { error: ADDON_TESTING_UNAVAILABLE });
    const addon = bridgePermission(req, id, "rewards:grant");
    if (action === "rewards.deliver" && !applyMutationRateLimit(req, res, `addon:${id}:rewards.deliver`)) return;
    let result = action === "rewards.deliver"
      ? await addonDeliveryService.request(addon.id, body, { permission: addon.permission })
      : action === "rewards.status"
        ? addonDeliveryService.get(addon.id, body.requestId)
        : addonDeliveryService.list(addon.id, body, { kind: "reward" });
    if (action === "rewards.status" && result?.delivery?.type === "message") result = null;
    audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, requestId: String(body.requestId || ""), status: result?.status || "", ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "players.message.send" || action === "players.message.status" || action === "players.message.list") {
    if (testContext) return json(res, 403, { error: ADDON_TESTING_UNAVAILABLE });
    const addon = bridgePermission(req, id, "players:message");
    if (action === "players.message.send" && !applyMutationRateLimit(req, res, `addon:${id}:players.message.send`)) return;
    let result = action === "players.message.send"
      ? await addonDeliveryService.request(addon.id, body, { permission: addon.permission, kind: "message" })
      : action === "players.message.status"
        ? addonDeliveryService.get(addon.id, body.requestId)
        : addonDeliveryService.list(addon.id, body, { kind: "message" });
    if (action === "players.message.status" && result?.delivery?.type !== "message") result = null;
    audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, requestId: String(body.requestId || ""), status: result?.status || "", ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "ops.health.summary" || action === "ops.health.players" || action === "ops.health.farms" || action === "ops.health.summary.v2") {
    const addon = authorize("ops:read");
    const result = action === "ops.health.players"
      ? await shareInFlight("addonOpsHealthPlayers", () => duneDb.addonOpsHealthPlayers(db))
      : action === "ops.health.farms"
        ? await shareInFlight("addonOpsHealthFarms", () => duneDb.addonOpsHealthFarms(db))
        : await shareInFlight("addonOpsHealthSummary", () => duneDb.addonOpsHealthSummary(db));
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "ops.activity.summary") {
    const addon = authorize("ops:read");
    const result = await shareInFlight("addonOpsActivitySummary", () => duneDb.addonOpsActivitySummary(db));
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "ops.resources.summary") {
    const addon = authorize("ops:read");
    const result = await shareInFlight("addonOpsResourcesSummary", () => duneDb.addonOpsResourcesSummary(db));
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "ops.combat.deaths") {
    const addon = authorize("ops:read");
    const result = await shareInFlight("addonOpsCombatDeaths", () => duneDb.addonOpsCombatDeaths(db));
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "ops.economy.summary") {
    const addon = authorize("ops:read");
    const result = await shareInFlight("addonOpsEconomySummary", () => duneDb.addonOpsEconomySummary(db));
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "ops.health.containers") {
    const addon = authorize("ops:read");
    const result = await collectContainerHealth();
    const ok = !result.error;
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, ok });
    return json(res, 200, { ok, result });
  }
  if (action === "server.hardware.status") {
    const addon = authorize("server:status");
    const result = await hardwareStatus();
    audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, sensorCount: result.temperatures.length, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "realtime.health" || action === "realtime.objects") {
    const addon = authorize("realtime:read");
    try {
      let result;
      if (action === "realtime.health") {
        result = await realtime.health();
      } else {
        // Player objects leave only for an addon that also holds players:read,
        // the same rule as the API key scope.
        let allowPlayers = false;
        try {
          authorize("players:read");
          allowPlayers = true;
        } catch {}
        result = await realtime.objects({ allowPlayers, ...parseObjectFilter({ kinds: body.kinds, map: body.map }) });
      }
      audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, ok: true });
      return json(res, 200, { ok: true, result });
    } catch (error) {
      if (!(error instanceof RealtimeError)) throw error;
      audit(config, req, auditAction, { id: addon.id, action, permission: addon.permission, ok: false, error: redact(error.message) });
      // An agent that is not running is a state the addon shows, not a fault of
      // the call: answer 200 with available:false so a polling addon needs no
      // error handling for it. Bad input stays an error.
      if (error.status === 400) return json(res, 400, { ok: false, error: error.message });
      return json(res, 200, { ok: true, result: { available: false, error: error.message } });
    }
  }
  if (action === "admin.items.grant") {
    if (testContext) return json(res, 403, { error: ADDON_TESTING_UNAVAILABLE });
    const addon = bridgePermission(req, id, "admin:grant-items");
    if (!applyMutationRateLimit(req, res, `addon:${id}:admin.items.grant`)) return;
    try {
      const result = await grantAddonItem(config, addon.id, body, {
        // The shared live capacity check: the backpack of the player the grant names. Lenient like the other live grants: only a
        // real capacity refusal blocks; a player the list cannot resolve or a backpack that cannot be read does not.
        checkCapacity: addonGrantCapacityCheck({ resolveTarget: resolvePlayerGrantTarget, check: duneDb.checkPlayerGrantCapacity, db, mockMode: config.mockMode })
      });
      audit(config, req, "addons.bridge", {
        id: addon.id,
        action,
        permission: addon.permission,
        requestId: result.requestId,
        playerId: result.playerId,
        itemId: result.itemId,
        quantity: result.quantity,
        quality: result.quality,
        duplicate: result.duplicate,
        ok: true
      });
      return json(res, 200, { ok: true, result });
    } catch (error) {
      audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, requestId: String(body.requestId || ""), ok: false, error: redact(error?.message || "Unexpected error.") });
      return json(res, 400, { ok: false, error: redact(error?.message || "Unexpected error.") });
    }
  }
  if (action.startsWith("scheduler.")) return addonSchedulerBridgeAction(req, res, id, action, body, testContext);
  if (action === "database.query" || action === "database.execute") {
    if (testContext) return json(res, 403, { error: ADDON_TESTING_UNAVAILABLE });
    const query = String(body.query || "");
    // Same guard as databaseQuery: empty or comments-only input classifies as
    // a write and reaches the backup spawn below.
    if (!hasExecutableStatement(query)) {
      return json(res, 400, { error: "No SQL statement to run." });
    }
    const readOnly = isReadOnlySql(query);
    const requiredPermission = readOnly ? "database:read" : "database:write";
    if (action === "database.query" && !readOnly) return json(res, 400, { error: "database.query accepts read-only SQL only. Use database.execute with database:write permission for write SQL." });
    const addon = bridgePermission(req, id, requiredPermission);
    if (!readOnly && !applyMutationRateLimit(req, res, `addon:${id}:database.execute`)) return;
    if (!readOnly && !config.mockMode) {
      await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: `addon-${addon.id}` } });
    }
    const result = await duneDb.runSql(db, query, !readOnly, { enforceReadOnly: true });
    audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, readOnly, rowCount: result.rowCount, command: result.command, ok: true });
    return json(res, 200, { ok: true, result });
  }
  audit(config, req, "addons.bridge", { id, action, ok: false, reason: "Unsupported addon action" });
  return json(res, 400, { error: `Unsupported addon action: ${action || "unknown"}` });
}

// Typed scheduler actions: the addon UI manages a server-side schedule with
// validated parameters only. No SQL from the iframe is persisted or replayed;
// the scheduled sweep SQL is built server-side in addonJobs.js.
async function addonSchedulerBridgeAction(req, res, id, action, body, testContext = null) {
  if (testContext) return json(res, 403, { error: ADDON_TESTING_UNAVAILABLE });
  if (id !== EDA_EXCHANGE_BOT_ADDON_ID) {
    audit(config, req, "addons.bridge", { id, action, ok: false, reason: "Scheduled jobs are not supported for this addon" });
    return json(res, 400, { error: "Scheduled jobs are not supported for this addon yet." });
  }
  if (action === "scheduler.schedule.get") {
    const addon = bridgePermission(req, id, "database:read");
    const result = readBuybackSchedule(config);
    audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "scheduler.schedule.set") {
    const payload = body.schedule && typeof body.schedule === "object" ? body.schedule : body;
    const addon = bridgePermission(req, id, "database:write");
    // Unattended background writes need an explicit extra approval from the
    // server owner, so any save that leaves the schedule enabled requires
    // scheduler:server too — including field updates that omit `enabled` on an
    // already-enabled schedule. Explicitly disabling only needs database:write.
    const leavesEnabled = payload.enabled === undefined ? readBuybackSchedule(config).enabled : payload.enabled === true;
    if (leavesEnabled) bridgePermission(req, id, ADDON_SCHEDULER_PERMISSION);
    if (!applyMutationRateLimit(req, res, `addon:${id}:scheduler.schedule.set`)) return;
    try {
      // Bridge saves always mark the schedule addon-sourced, so scheduled runs
      // keep re-verifying the addon's approved permissions.
      const result = saveBuybackSchedule(config, payload, { source: "addon" });
      audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, enabled: result.enabled, intervalMinutes: result.intervalMinutes, exchangeId: result.exchangeId, buybackPercent: result.buybackPercent, maxBuys: result.maxBuys, ok: true });
      return json(res, 200, { ok: true, result });
    } catch (error) {
      audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, ok: false, error: redact(error?.message || "Unexpected error.") });
      return json(res, 400, { ok: false, error: redact(error?.message || "Unexpected error.") });
    }
  }
  if (action === "scheduler.probe") {
    const addon = bridgePermission(req, id, "database:read");
    try {
      const result = await probeBuybackEligibility(config, db, body.schedule && typeof body.schedule === "object" ? body.schedule : body);
      audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, eligible: result.eligible, exchangeId: result.exchangeId, ok: true });
      return json(res, 200, { ok: true, result });
    } catch (error) {
      audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, ok: false, error: redact(error?.message || "Unexpected error.") });
      return json(res, 400, { ok: false, error: redact(error?.message || "Unexpected error.") });
    }
  }
  if (action === "scheduler.run") {
    const addon = bridgePermission(req, id, "database:write");
    if (!applyMutationRateLimit(req, res, `addon:${id}:scheduler.run`)) return;
    try {
      const result = await addonJobScheduler.runNow({ trigger: "manual" });
      audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, status: result.status, eligible: result.eligible, purchased: result.purchased, ok: true });
      return json(res, 200, { ok: true, result });
    } catch (error) {
      audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, ok: false, error: redact(error?.message || "Unexpected error.") });
      return json(res, 400, { ok: false, error: redact(error?.message || "Unexpected error.") });
    }
  }
  if (action === "scheduler.seed.schedule.get") {
    const addon = bridgePermission(req, id, "database:read");
    const result = readSeedSchedule(config);
    audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, ok: true });
    return json(res, 200, { ok: true, result });
  }
  if (action === "scheduler.seed.schedule.set") {
    const payload = body.schedule && typeof body.schedule === "object" ? body.schedule : body;
    const addon = bridgePermission(req, id, "database:write");
    const leavesEnabled = payload.enabled === undefined ? readSeedSchedule(config).enabled : payload.enabled === true;
    if (leavesEnabled) bridgePermission(req, id, ADDON_SCHEDULER_PERMISSION);
    if (!applyMutationRateLimit(req, res, `addon:${id}:scheduler.seed.schedule.set`)) return;
    try {
      const result = saveSeedSchedule(config, payload, { source: "addon" });
      audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, enabled: result.enabled, intervalMinutes: result.intervalMinutes, exchangeId: result.exchangeId, priceMultiplier: result.priceMultiplier, ok: true });
      return json(res, 200, { ok: true, result });
    } catch (error) {
      audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, ok: false, error: redact(error?.message || "Unexpected error.") });
      return json(res, 400, { ok: false, error: redact(error?.message || "Unexpected error.") });
    }
  }
  if (action === "scheduler.seed.run") {
    const addon = bridgePermission(req, id, "database:write");
    if (!applyMutationRateLimit(req, res, `addon:${id}:scheduler.seed.run`)) return;
    try {
      const result = await addonJobScheduler.runNow({ trigger: "manual", job: "seed" });
      audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, status: result.status, listingCount: result.listingCount, ok: true });
      return json(res, 200, { ok: true, result });
    } catch (error) {
      audit(config, req, "addons.bridge", { id: addon.id, action, permission: addon.permission, ok: false, error: redact(error?.message || "Unexpected error.") });
      return json(res, 400, { ok: false, error: redact(error?.message || "Unexpected error.") });
    }
  }
  audit(config, req, "addons.bridge", { id, action, ok: false, reason: "Unsupported addon action" });
  return json(res, 400, { error: `Unsupported addon action: ${action}` });
}

async function installedAddonsRoute() {
  await syncInstalledAddonLifecycleFromCommunity();
  return listInstalledAddons(config);
}

async function syncInstalledAddonLifecycleFromCommunity() {
  try {
    syncInstalledAddonLifecycle(config, await fetchCommunityAddons());
  } catch {
    // Keep the last known local lifecycle state when the community catalog is unreachable.
  }
}

function addonContentRoute(req, res, path) {
  const parts = path.split("/");
  const id = decodeURIComponent(parts[4] || "");
  const contentPath = decodeURIComponent(parts.slice(6).join("/"));
  const target = installedAddonContentPath(config, id, contentPath);
  if (!existsSync(target)) return json(res, 404, { error: "Addon content file not found." });
  res.writeHead(200, withSecurityHeaders({
    "content-type": contentTypeForPath(target),
    "x-frame-options": "SAMEORIGIN",
    "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-ancestors 'self'; sandbox allow-scripts"
  }));
  // host-view: static (installed addon files, no host output)
  createReadStream(target).pipe(res);
}

async function liveMapMarkersRoute(req, res, url) {
  return dbJson(res, async () => {
    const configPayload = duneDb.liveMapConfigPayload(url.searchParams.get("map") || "");
    const activeMap = configPayload.map.actorMap || configPayload.map.key;
    const partitionId = url.searchParams.get("partitionId") || "";
    const includeStatic = url.searchParams.get("static") !== "0";
    // Fetched ahead of the Promise.all because the cycle resolver needs the
    // partition ids: without a partitionId they are the only way to reach a
    // container that logs the layout.
    const partitions = await duneDb.liveMapPartitions(db).catch(() => ({ rows: [] }));
    // Resolved once and handed to liveMapSpice: left to fetch its own, the two
    // would race the 30s cache (no in-flight dedupe) and shell out twice.
    const cycle = await resolveCoriolisCycle({
      map: activeMap,
      partitionId,
      deepDesertPartitionIds: (partitions.rows || []).filter((row) => String(row.map) === "DeepDesert").map((row) => row.partition_id)
    }).catch(() => ({ seed: null, nextCycleAt: null, layout: null }));
    const [markers, spice, poi] = await Promise.all([
      duneDb.liveMapMarkers(db, activeMap, resultErrorText(req.authSession)),
      liveMapSpice(db, config, activeMap, { partitionId, includeStaticPool: includeStatic, resolveCycle: async () => cycle }).catch(() => ({ capabilities: { ...(includeStatic ? { spice: false } : {}), spice_active: false, flour_sand: false }, rows: [] })),
      includeStatic ? liveMapPoi(db, activeMap, { repoRoot: config.repoRoot }).catch(() => ({ capabilities: {}, rows: [] })) : Promise.resolve({ capabilities: {}, rows: [] })
    ]);
    return filterMapAccess({
      ...markers,
      ...configPayload,
      capabilities: { ...markers.capabilities, ...spice.capabilities, ...poi.capabilities },
      knownSubtypes: poi.knownSubtypes || {},
      subtypeLabels: poi.subtypeLabels || {},
      poiYields: poi.poiYields || {},
      overlays: { ...markers.overlays, spice: spice.reason || "" },
      rows: [...markers.rows, ...spice.rows, ...poi.rows],
      // Every server container reports the identical farm-wide seed and
      // cycle boundary -- resolveCoriolisCycle just prefers asking the
      // selected partitionId's own container first (more likely to actually
      // be running than a fixed default) before falling back to the
      // overmap/survival-1 default.
      // From the cycle this route resolved, not from spice. liveMapSpice is
      // handed that same cycle, so the values are identical when it succeeds --
      // but its catch path returns no seed at all, which used to serve an empty
      // seed beside a perfectly good coriolisLayout.
      coriolisSeed: cycle.seed || "",
      coriolisNextCycleAt: cycle.nextCycleAt || "",
      coriolisSeedStaleSince: cycle.staleSince || "",
      // Which cartography layout is live, for the terrain renderer. Null when it
      // cannot be read or the cycle has expired; the client then draws the flat
      // image rather than guessing. ?? not ||: layout 0 is valid.
      coriolisLayout: cycle.layout ?? null,
      partitions: partitions.rows || []
    }, action => principalMay(req, action));
  });
}

async function liveMapTeleportPlayerRoute(req, res) {
  const body = await readJson(req);
  const playerId = String(body.playerId || "");
  const payload = {
    playerId,
    x: Number(body.x),
    y: Number(body.y),
    z: Number(body.z ?? 5000),
    yaw: Number(body.yaw || 0),
    partitionId: Number(body.partitionId || 0)
  };
  if (!Number.isFinite(payload.x) || !Number.isFinite(payload.y) || !Number.isFinite(payload.z)) {
    return json(res, 400, { error: "Valid X, Y, and Z coordinates are required." });
  }
  if (body.online === true) {
    try {
      const resolved = await duneDb.teleportPlayer(db, playerId, { mode: "coordinates", ...payload });
      const outside = duneDb.liveMapTeleportBoundsError(resolved.map, payload.x, payload.y);
      if (outside) return json(res, 400, { error: outside });
      const runtime = await duneDb.liveMapPartitionRuntimeState(db, resolved.partitionId);
      if (runtime.known && (!runtime.exists || !runtime.ready)) {
        return json(res, 409, { error: "The destination partition is offline. Start it through normal in-game travel before teleporting a player there." });
      }
      const taskPayload = { ...payload, playerId: resolved.playerId, partitionId: resolved.partitionId };
      buildDuneArgs("adminTeleport", taskPayload);
      if (!applyMutationRateLimit(req, res, "live-map.teleport.live")) return;
      audit(config, req, "live-map.teleport.live", { playerId: resolved.playerId, x: payload.x, y: payload.y, z: payload.z, partitionId: resolved.partitionId });
      return json(res, 202, { path: "live", task: startTask(req, "admin", "adminTeleport", taskPayload) });
    } catch (error) {
      const failure = apiErrorPayload(error, 400);
      return json(res, failure.status, failure.body);
    }
  }
  try {
    const partition = ((await duneDb.liveMapPartitions(db)).rows || []).find((row) => Number(row.partition_id) === payload.partitionId);
    const outside = partition && duneDb.liveMapTeleportBoundsError(partition.map, payload.x, payload.y);
    if (outside) return json(res, 400, { error: outside });
    if (!applyMutationRateLimit(req, res, "live-map.teleport.offline")) return;
    const result = await duneDb.teleportOfflinePlayerToCoords(db, playerId, payload);
    audit(config, req, "live-map.teleport.offline", { playerId, supported: result.supported, x: payload.x, y: payload.y, z: payload.z, partitionId: payload.partitionId });
    return json(res, 200, { path: "offline", ...result });
  } catch (error) {
    audit(config, req, "live-map.teleport.offline", { playerId, supported: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

// Use the same live host inventory as the save path. A queued task checks
// membership again at execution time in case a VPN has gone offline.
async function serverLocalIps() {
  if (config.mockMode) return { selected: "auto", addresses: [] };
  const result = await runDune(config, ["config", "local-ips"]);
  if (result.code !== 0) throw new Error("Could not read local network interfaces.");
  const addresses = [];
  let selected;
  for (const line of result.stdout.split(/\r?\n/)) {
    const [key, value] = line.split("\t");
    if (key === "selected" && (value === "auto" || isIPv4(value))) selected = value;
    else if (isIPv4(key) && value) addresses.push({ address: key, interface: value });
  }
  if (!selected) throw new Error("Could not read the saved Local IP.");
  return { selected, addresses };
}

async function commandJson(res, operation, payload = {}) {
  if (config.mockMode) return json(res, 200, mockCommand(operation));
  const args = buildDuneArgs(operation, payload);
  const result = await readCommandCache.run(JSON.stringify(args), () => runDune(config, args));
  return json(res, 200, { operation, stdout: result.stdout, stderr: result.stderr, exitCode: result.code });
}

async function mapsListRoute(res, url) {
  const result = config.mockMode
    ? mockCommand("mapsList")
    : await safeCommand("mapsList", {}, statusCommandCache);
  return json(res, 200, buildMapsListResponse(result, { includeRaw: includeRawStatus(url) }));
}

async function clearAdminHistoryRoute(req, res) {
  const body = await readJson(req).catch(() => ({}));
  const historyDir = join(config.repoRoot, "runtime/generated");
  const historyFile = join(historyDir, "admin-command-history.tsv");
  mkdirSync(historyDir, { recursive: true });
  if (body.scope === "admin-tools") {
    const current = existsSync(historyFile) ? readFileSync(historyFile, "utf8") : "";
    const next = current.split(/\r?\n/).filter((line) => line && !isAdminToolsHistoryLine(line)).join("\n");
    writeFileSync(historyFile, next ? `${next}\n` : "");
    audit(config, req, "admin.history.clear", { ok: true, scope: "admin-tools" });
    return json(res, 200, { ok: true });
  }
  writeFileSync(historyFile, "");
  writeFileSync(join(historyDir, "admin-command-audit.jsonl"), "");
  audit(config, req, "admin.history.clear", { ok: true, scope: "all" });
  return json(res, 200, { ok: true });
}

function isAdminToolsHistoryLine(line) {
  const parts = String(line || "").split("\t");
  const command = String(parts[1] || "").trim();
  const target = String(parts[2] || "").trim();
  if (/^(?:web-(?:broadcast|shutdown-broadcast|map-chat)|scheduled-map-chat(?:-now)?)$/i.test(command)) return true;
  if (/^web-hydrate-all$/i.test(command)) return true;
  if (/^KickPlayer$/i.test(command) && /^(all|\*)$/i.test(target)) return true;
  return false;
}

async function safeCommandJson(res, operation, payload = {}) {
  if (config.mockMode) return json(res, 200, mockCommand(operation));
  return json(res, 200, await safeCommand(operation, payload));
}

async function backupsListRoute(res) {
  const session = res.req?.authSession;
  const currentBattlegroupId = readCurrentBattlegroupId(config) || "Unknown";
  if (config.mockMode) return json(res, 200, backupListForSession(session, { ...mockCommand("backupList"), currentBattlegroupId, rows: [] }));
  const result = await runDune(config, buildDuneArgs("backupList"));
  return json(res, 200, backupListForSession(session, { operation: "backupList", stdout: result.stdout, stderr: result.stderr, exitCode: result.code, currentBattlegroupId, rows: enrichBackupRows(config, parseBackupListRows(result.stdout)) }));
}

async function externalBackupImportRoute(req, res) {
  const form = await readMultipartForm(req, config.maxUploadBytes);
  const backup = form.files.find((file) => file.fieldName === "backup");
  const metadata = form.files.find((file) => file.fieldName === "metadata");
  if (!backup) return json(res, 400, { error: "Select a .backup file to import." });
  if (!metadata) return json(res, 400, { error: "Select the matching .backup.yaml file to import." });

  const backupName = basename(backup.fileName || "");
  const metadataName = basename(metadata.fileName || "");
  if (!/\.backup$/i.test(backupName)) return json(res, 400, { error: "The backup file must end with .backup." });
  if (!/\.ya?ml$/i.test(metadataName)) return json(res, 400, { error: "The metadata file must end with .yaml or .yml." });
  if (!backup.content.length) return json(res, 400, { error: "The selected .backup file is empty." });
  if (!metadata.content.length) return json(res, 400, { error: "The selected metadata file is empty." });

  const backupDir = resolve(config.repoRoot, "runtime/backups/db");
  mkdirSync(backupDir, { recursive: true });
  const importedName = nextImportedBackupName(backupDir);
  const backupPath = resolve(backupDir, importedName);
  const metadataPath = `${backupPath}.yaml`;
  writeFileSync(backupPath, backup.content, { mode: 0o600 });
  writeFileSync(metadataPath, normalizeImportedBackupMetadata(config, metadata.content), { mode: 0o600 });
  chmodSync(backupPath, 0o600);
  chmodSync(metadataPath, 0o600);
  audit(config, req, "backup.import-external", { backup: importedName, sourceBackup: backupName, sourceMetadata: metadataName });

  const result = await runDune(config, buildDuneArgs("backupList"));
  const rows = enrichBackupRows(config, parseBackupListRows(result.stdout));
  return json(res, 200, { ok: true, backup: importedName, rows, row: rows.find((row) => row.name === importedName) || null });
}

async function systemBackupRestoreRoute(req, res, name) {
  // Decrypts and rewrites this host's configuration, secrets and database, so
  // it is rate limited alongside the other expensive system-backup operations.
  if (!applyMutationRateLimit(req, res, "backups.system.restore")) return;
  if (!validSystemArchiveName(name)) return json(res, 400, { error: "Invalid system backup name." });

  const body = await readJson(req);
  const passphrase = String(body?.passphrase || "");
  if (passphrase.length < 12) return json(res, 400, { error: "The passphrase must be at least 12 characters." });
  if (passphrase.length > 1024) return json(res, 400, { error: "The passphrase is too long." });
  if (new Set(passphrase).size < 5) {
    return json(res, 400, { error: "The passphrase must use at least 5 different characters." });
  }

  const identityMode = body?.identityMode === "adopt-backup" || body?.identityMode === "keep-current"
    ? body.identityMode
    : "";
  // Same shape as identityMode: an unrecognized value becomes no flag rather
  // than a guess, and restore_system() only requires an explicit answer when
  // the archive and this host both genuinely have their own audit log.
  const auditLogMode = body?.auditLogMode === "adopt-backup" || body?.auditLogMode === "keep-current"
    ? body.auditLogMode
    : "";
  // Dry run unless apply is explicitly set: a request that loses its flag must
  // not replace the host.
  //
  // Refused rather than coerced when it is neither: `apply: "true"` used to
  // fall through to a dry run and return 202 with a task, so a client that
  // sent a string reported a successful restore while nothing had been
  // applied. Failing safe is right; failing safe SILENTLY is not.
  const applyRaw = body?.apply;
  const applyRecognized = applyRaw === undefined || applyRaw === null
    || applyRaw === true || applyRaw === false
    || applyRaw === 1 || applyRaw === 0
    || applyRaw === "1" || applyRaw === "0" || applyRaw === "";
  if (!applyRecognized) {
    return json(res, 400, { error: 'The "apply" field must be true or false.' });
  }
  const apply = applyRaw === true || applyRaw === 1 || String(applyRaw || "") === "1";

  // Hashed BEFORE the dry run rather than after it. Hashing on completion would
  // record whatever the file is by then, so an archive swapped after the dry run
  // read it would be the one the apply is authorized against -- bytes nobody
  // previewed. Taking it first means any later change disagrees at apply time.
  const archiveHash = await systemArchiveHash(config, name);
  const principal = restorePrincipalOf(req);

  if (apply) {
    // The gate that used to live only in the browser. Checked before audit()
    // and before any task exists, so a refused apply leaves nothing behind.
    const verdict = restorePreviewReceipts.verify({ principal, archiveName: name, archiveHash, identityMode, auditLogMode });
    if (!verdict.ok) {
      audit(config, req, "backup.restore-system-refused", { backup: name, reason: verdict.reason });
      return json(res, 409, { error: restorePreviewRejectionMessage(verdict.reason) });
    }
  }

  audit(config, req, "backup.restore-system", { backup: name, apply, identityMode, auditLogMode });
  // The passphrase rides in options.env, never the payload above, which is what
  // audit() records.
  return task(req, res, "backup", "backupSystemRestore", { backup: name, apply, identityMode, auditLogMode }, {
    env: {
      DUNE_SYSTEM_BACKUP_PASSPHRASE: passphrase,
      // Re-checked inside db.sh against a private copy it makes itself. The
      // verify() above runs here, seconds before the shell opens the file, and
      // an upload can rename a different archive onto this name in between --
      // so this digest, not that check, is what actually binds the bytes.
      // Sent on a preview too: a dry run that reports on one archive must not
      // mint a receipt describing another.
      ...(archiveHash ? { DUNE_SYSTEM_RESTORE_EXPECTED_SHA256: archiveHash } : {})
    },
    // Recorded on success only: a preview that failed -- a wrong passphrase, a
    // corrupt archive -- must not authorize an apply. Consumed on a successful
    // apply, but deliberately NOT on a failed one, so Postgres being down does
    // not also cost the operator their preview.
    onSuccess: () => {
      if (apply) restorePreviewReceipts.consume({ principal, archiveName: name });
      else restorePreviewReceipts.record({ principal, archiveName: name, archiveHash, identityMode, auditLogMode });
    }
  });
}

// One operator's preview must not authorize another's apply, and an API key
// must not be able to ride a browser session's preview. authDisabled dev mode
// yields a fixed session id, which is correct -- there is one principal.
function restorePrincipalOf(req) {
  const session = req.authSession;
  if (session?.apiKeyId) return `key:${session.apiKeyId}`;
  return `session:${session?.id || "unknown"}`;
}

async function systemBackupCreateRoute(req, res) {
  // pg_dump + gzip + a deliberately maximal S2K is expensive, and each run
  // leaves another archive of every credential on disk.
  if (!applyMutationRateLimit(req, res, "backups.system.create")) return;
  const body = await readJson(req);
  if (body?.includeDiagnosticLogs !== undefined && typeof body.includeDiagnosticLogs !== "boolean") {
    return json(res, 400, { error: "Include Diagnostic Logs must be true or false." });
  }
  const includeDiagnosticLogs = body?.includeDiagnosticLogs === true;
  const diagnosticLogsEnv = { DUNE_SYSTEM_BACKUP_INCLUDE_DIAGNOSTIC_LOGS: includeDiagnosticLogs ? "1" : "0" };
  if (body?.useSavedPassphrase === true) {
    if (!systemBackupPassphraseStatus(config).saved) {
      return json(res, 400, { error: "No passphrase is saved. Save one under Automatic System Backups first." });
    }
    audit(config, req, "backup.create-system", { passphraseSource: "saved", includeDiagnosticLogs });
    // The path, not the secret: db.sh reads the file itself.
    return task(req, res, "backup", "backupSystemCreate", {}, {
      env: { ...diagnosticLogsEnv, DUNE_SYSTEM_BACKUP_PASSPHRASE: "", DUNE_SYSTEM_BACKUP_PASSPHRASE_FILE: systemBackupPassphrasePaths(config).file }
    });
  }
  const passphrase = typeof body?.passphrase === "string" ? body.passphrase : "";
  // Validated before any task exists, so a rejected request leaves no trace.
  const problem = systemBackupPassphraseProblem(passphrase);
  if (problem) return json(res, 400, { error: problem });

  audit(config, req, "backup.create-system", { includeDiagnosticLogs });
  // The passphrase goes in options.env -- never the payload, which is audited,
  // and never argv, which appears in the task result and in ps output.
  return task(req, res, "backup", "backupSystemCreate", {}, { env: { ...diagnosticLogsEnv, DUNE_SYSTEM_BACKUP_PASSPHRASE: passphrase } });
}

// Accepts the same .tar the download hands out, or a bare .tar.gz.enc for an
// archive someone already had. The body is the file itself rather than a
// multipart form: there is only one file to send now that the pair travels
// together, and a raw body streams to disk without a boundary parser standing
// between a gigabyte of upload and the filesystem.
const IMPORT_STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SYSTEM_BACKUP_SIDECAR_MAX_BYTES = 1024 * 1024;

function sweepStaleImportStaging(directory) {
  try {
    for (const entry of readdirSync(directory)) {
      if (!/^import-\d+-\d+\.partial$/.test(entry)) continue;
      const full = resolve(directory, entry);
      // mtime rather than the timestamp in the name: the name records when the
      // upload started, mtime when it last wrote, so a slow upload stays young.
      if (Date.now() - statSync(full).mtimeMs < IMPORT_STAGING_MAX_AGE_MS) continue;
      rmSync(full, { force: true });
    }
  } catch {
    // A sweep that cannot run must not stop the upload it was tidying up for.
  }
}

async function systemBackupImportRoute(req, res) {
  if (!applyMutationRateLimit(req, res, "backups.system.import")) return;
  const query = new URL(req.url || "/", "http://localhost").searchParams;
  // Stripped of control characters, not just basename()'d: this reaches the
  // sidecar verbatim as `imported_from:`, and a CR/LF there would let an
  // uploader inject extra YAML lines (a second backup_origin/server_title)
  // that the console would read back as fact.
  const suppliedName = sanitizeUploadFilename(basename(String(query.get("filename") || ""))).replace(/\.tar$/i, "");
  const onConflict = query.get("onConflict") || "";

  const directory = systemBackupDir(config);
  mkdirSync(directory, { recursive: true });
  // backup_system chmods this directory 700; mkdirSync alone leaves it at
  // umask default (often 0755) the first time anything writes here, and an
  // import can be that first write on a fresh host.
  chmodSync(directory, 0o700);
  // A process kill or container restart mid-upload strands the staging file,
  // and nothing else reclaims it: pruning walks valid archive names only. Sweep
  // stale ones here, where the directory is already open and a concurrent
  // upload's own file is far too young to match.
  sweepStaleImportStaging(directory);
  const staging = resolve(directory, `import-${Date.now()}-${Math.floor(Math.random() * 1e9)}.partial`);
  const discard = () => { try { rmSync(staging, { force: true }); } catch { /* nothing to clean up */ } };

  try {
    const received = await streamRequestToFile(req, staging, config.maxUploadBytes);
    if (!received) { discard(); return json(res, 400, { error: "The uploaded file was empty." }); }

    const head = Buffer.alloc(512);
    const handle = createReadStream(staging, { start: 0, end: 511 });
    const chunks = [];
    for await (const chunk of handle) chunks.push(chunk);
    Buffer.concat(chunks).copy(head);

    // What arrived: the bundle, or a bare archive.
    let archiveSource = { path: staging, start: 0, size: received };
    let sidecarText = "";
    let originalName = suppliedName;
    let encryption = "";

    if (looksLikeTar(head)) {
      const members = readTarMemberIndex(staging);
      const archive = members.find((member) => validSystemArchiveName(member.name));
      if (!archive) { discard(); return json(res, 400, { error: "That .tar does not contain a system backup archive." }); }
      const sidecar = members.find((member) => member.name === `${archive.name}.yaml`);
      if (sidecar && sidecar.size > SYSTEM_BACKUP_SIDECAR_MAX_BYTES) {
        discard();
        return json(res, 400, { error: "The system backup metadata is too large." });
      }
      archiveSource = { path: staging, start: archive.start, size: archive.size };
      originalName = archive.name;
      if (sidecar) sidecarText = await readSlice(staging, sidecar.start, sidecar.size);
      const inner = Buffer.alloc(6);
      (await readSliceBuffer(staging, archive.start, 6)).copy(inner);
      const format = readEncryptedArchiveHeader(inner);
      if (!format.ok) { discard(); return json(res, 400, { error: format.reason }); }
      encryption = format.encryption;
    } else {
      const format = readEncryptedArchiveHeader(head);
      if (!format.ok) { discard(); return json(res, 400, { error: format.reason }); }
      encryption = format.encryption;
    }

    // Naming. An archive whose name does not conform would land where restore,
    // download and delete all refuse to touch it, so it is renamed rather than
    // stored unusable.
    let name = validSystemArchiveName(originalName) ? originalName : mintSystemBackupName();
    let renamedFrom = "";
    if (existsSync(resolve(directory, name))) {
      // Never decide this silently: overwriting destroys the only copy of the
      // credentials in the archive already there.
      if (onConflict !== "overwrite" && onConflict !== "rename") {
        discard();
        return json(res, 409, { error: "A system backup with that name already exists.", conflict: name });
      }
      if (onConflict === "rename") { renamedFrom = name; name = mintSystemBackupName(); }
    } else if (name !== originalName) {
      renamedFrom = originalName || "the uploaded file";
    }

    const target = resolve(directory, name);
    if (!target.startsWith(`${directory}/`)) { discard(); return json(res, 400, { error: "Invalid system backup name." }); }

    if (archiveSource.start === 0 && archiveSource.size === received) {
      renameSync(staging, target);
    } else {
      await writeSlice(staging, archiveSource.start, archiveSource.size, target);
      discard();
    }
    chmodSync(target, 0o600);

    const metadata = sidecarText
      ? normalizeImportedSystemMetadata(sidecarText, { importedFrom: originalName, encryption })
      : synthesizeSystemMetadata({ archiveName: name, importedFrom: originalName, encryption });
    writeFileSync(`${target}.yaml`, metadata, { mode: 0o600 });
    chmodSync(`${target}.yaml`, 0o600);

    audit(config, req, "backup.import-system", { backup: name, renamedFrom, hadSidecar: Boolean(sidecarText) });
    return json(res, 200, { ok: true, backup: name, renamedFrom, hadSidecar: Boolean(sidecarText), encryption, rows: listSystemBackups(config) });
  } catch (error) {
    discard();
    return json(res, error.statusCode || 400, { error: error.message || "The upload failed." });
  }
}

async function readSliceBuffer(filePath, start, length) {
  const chunks = [];
  for await (const chunk of createReadStream(filePath, { start, end: start + length - 1 })) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function readSlice(filePath, start, length) {
  return (await readSliceBuffer(filePath, start, length)).toString("utf8");
}

function writeSlice(filePath, start, length, destination) {
  return pipeline(createReadStream(filePath, { start, end: start + length - 1 }), createWriteStream(destination, { mode: 0o600 }));
}

async function sendSystemBackupArchive(req, res, name) {
  // Limited like create, import, restore and delete-all, though it is a GET:
  // this is the route that streams an encrypted copy of .env, every file in
  // runtime/secrets and the IAM policies. It was the only system-backup route
  // with no ceiling at all, so a browser session could pull the host's whole
  // credential set as fast as the disk allows.
  if (!applyMutationRateLimit(req, res, "backups.system.download")) return;
  if (!validSystemBackupName(name)) return json(res, 400, { error: "Invalid system backup name." });
  const directory = systemBackupDir(config);
  const archivePath = resolve(directory, name);
  if (!archivePath.startsWith(`${directory}/`)) return json(res, 400, { error: "Invalid system backup path." });
  if (!existsSync(archivePath)) return json(res, 404, { error: "System backup was not found." });

  audit(config, req, "backup.download-system", { backup: name });

  // A sidecar asked for by name, and ?raw=1 for scripts, still stream the single
  // file. Everything else gets the pair, because moving a backup to a new host
  // means moving both and the sidecar is the easy one to forget.
  const wantsRaw = new URL(req.url || "/", "http://localhost").searchParams.get("raw") === "1";
  if (wantsRaw || name.endsWith(".yaml")) {
    res.writeHead(200, withSecurityHeaders({
      "content-type": "application/octet-stream",
      "content-length": statSync(archivePath).size,
      "content-disposition": `attachment; filename="${name.replace(/"/g, "")}"`
    }));
    // host-view: binary (backup archive, exact grant required)
    createReadStream(archivePath).pipe(res);
    return;
  }

  // Uncompressed on purpose. gzip would make Content-Length unknowable before
  // the last byte, and the payload is already encrypted, so there is nothing
  // for it to compress -- it would spend CPU on a GB file to save nothing.
  const members = systemBackupBundleMembers(config, name);
  res.writeHead(200, withSecurityHeaders({
    "content-type": "application/x-tar",
    "content-length": tarArchiveLength(members),
    "content-disposition": `attachment; filename="${name.replace(/"/g, "")}.tar"`
  }));
  for (const member of members) {
    // host-view: binary (backup archive, exact grant required)
    res.write(createTarHeader(member.name, member.size));
    // The declared Content-Length was computed from stat(); if the file is not
    // the size it claimed, stop rather than finish a tar that does not match its
    // own headers.
    let written = 0;
    const source = createReadStream(member.path);
    source.on("data", (chunk) => { written += chunk.length; });
    // host-view: binary (backup archive, exact grant required)
    await pipeline(source, res, { end: false });
    if (written !== member.size) return res.destroy();
    const padding = tarPadding(member.size);
    // host-view: binary (backup archive, exact grant required)
    if (padding) res.write(Buffer.alloc(padding, 0));
  }
  // host-view: binary (backup archive, exact grant required)
  res.end(Buffer.alloc(TAR_TRAILER_BYTES, 0));
}

async function backupDownloadRoute(req, res, backupName) {
  if (!validBackupDownloadName(backupName)) return json(res, 400, { error: "Invalid backup name." });
  const backupDir = resolve(config.repoRoot, "runtime/backups/db");
  const backupPath = resolve(backupDir, backupName);
  const metadataPath = `${backupPath}.yaml`;
  if (!backupPath.startsWith(`${backupDir}/`)) return json(res, 400, { error: "Invalid backup path." });
  if (!existsSync(backupPath)) return json(res, 404, { error: "Backup file was not found." });
  if (!existsSync(metadataPath)) return json(res, 404, { error: "Backup metadata .yaml file was not found." });

  audit(config, req, "backup.download-database", { backup: backupName });
  const archiveName = `${backupName}.tar.gz`;
  const members = [
    { name: backupName, path: backupPath, size: statSync(backupPath).size },
    { name: `${backupName}.yaml`, path: metadataPath, size: statSync(metadataPath).size }
  ];
  res.writeHead(200, withSecurityHeaders({
    "content-type": "application/gzip",
    "content-disposition": `attachment; filename="${archiveName.replace(/"/g, "")}"`
  }));
  const gzip = createGzip({ level: 1 });
  gzip.on("error", () => {});
  let currentSource = null;
  let outError = null;
  // host-view: binary (backup archive, exact grant required)
  const outPromise = pipeline(gzip, res).catch((error) => {
    outError = error;
    if (currentSource && !currentSource.destroyed) currentSource.destroy(error);
  });
  const writeGzipChunk = async (chunk) => {
    if (outError) throw outError;
    if (gzip.destroyed || res.destroyed || res.writableEnded) {
      throw outError || new Error("Backup download stream closed prematurely.");
    }
    if (!gzip.write(chunk)) {
      await new Promise((resolveWrite, rejectWrite) => {
        const onDrain = () => { cleanup(); resolveWrite(); };
        const onClose = () => { cleanup(); rejectWrite(outError || new Error("Backup download stream closed prematurely.")); };
        const onError = (error) => { cleanup(); rejectWrite(error); };
        const cleanup = () => {
          gzip.off("drain", onDrain);
          gzip.off("close", onClose);
          gzip.off("error", onError);
        };
        gzip.on("drain", onDrain);
        gzip.on("close", onClose);
        gzip.on("error", onError);
      });
    }
    if (outError) throw outError;
  };
  try {
    for (const member of members) {
      await writeGzipChunk(createTarHeader(member.name, member.size));
      let written = 0;
      const source = createReadStream(member.path);
      currentSource = source;
      source.on("error", () => {});
      source.on("data", (chunk) => {
        written += chunk.length;
        if (written > member.size) {
          source.destroy(new Error("Backup file size changed during download."));
        }
      });
      await pipeline(source, gzip, { end: false });
      currentSource = null;
      if (outError) throw outError;
      if (written !== member.size) {
        throw new Error("Backup file size changed during download.");
      }
      const padding = tarPadding(member.size);
      if (padding) await writeGzipChunk(Buffer.alloc(padding, 0));
    }
    gzip.end(Buffer.alloc(TAR_TRAILER_BYTES, 0));
    await outPromise;
    if (outError) throw outError;
  } catch (error) {
    if (currentSource && !currentSource.destroyed) currentSource.destroy(error);
    if (!gzip.destroyed) gzip.destroy(error);
    await outPromise;
    if (!res.destroyed) res.destroy();
  }
}

async function systemBackupAutoStatusRoute(res) {
  const passphrase = systemBackupPassphraseStatus(config);
  const totals = automaticSystemBackupTotals(listSystemBackups(config));
  const extra = { passphraseSaved: passphrase.saved, passphraseSavedAt: passphrase.savedAt, ...totals };
  if (config.mockMode) {
    return json(res, 200, { ...mockCommand("backupSystemAutoStatus"), status: { ok: true, enabled: false, backupTime: "04:30", intervalHours: "24", keep: "7", includeDiagnosticLogs: false, execution: "", timer: "not installed", nextRun: "", lastRunAt: "", lastResult: "", lastMessage: "", lastArchive: "", reason: "", ...extra } });
  }
  const result = await safeCommand("backupSystemAutoStatus");
  return json(res, 200, { ...result, status: { ...parseSystemBackupAutoStatus(result), ...extra } });
}

async function systemBackupAutoRoute(req, res) {
  const body = await readJson(req);
  if (body?.includeDiagnosticLogs !== undefined && typeof body.includeDiagnosticLogs !== "boolean") {
    return json(res, 400, { error: "Include Diagnostic Logs must be true or false." });
  }
  if (body?.enabled === true && !systemBackupPassphraseStatus(config).saved) {
    return json(res, 400, { error: "Save a passphrase before enabling scheduled system backups." });
  }
  const operation = body?.enabled === true ? "backupSystemAutoEnable" : "backupSystemAutoDisable";
  return task(req, res, "backup", operation, { time: body?.time, intervalHours: body?.intervalHours, keep: body?.keep, includeDiagnosticLogs: body?.includeDiagnosticLogs });
}

// Write-only: no route reads the passphrase back, so a stolen session can
// replace it but never learn it.
async function systemBackupPassphraseSaveRoute(req, res) {
  if (!applyMutationRateLimit(req, res, "backups.system.passphrase")) return;
  const body = await readJson(req);
  const passphrase = typeof body?.passphrase === "string" ? body.passphrase : "";
  if (passphrase !== (typeof body?.passphraseConfirm === "string" ? body.passphraseConfirm : "")) {
    return json(res, 400, { error: "The passphrases don't match." });
  }
  const problem = systemBackupPassphraseProblem(passphrase);
  if (problem) return json(res, 400, { error: problem });
  if (systemBackupInProgress(config)) {
    return json(res, 409, { error: "A system backup or restore is running. Save the passphrase when it finishes." });
  }
  let saved;
  try {
    saved = saveSystemBackupPassphrase(config, passphrase);
  } catch (error) {
    if (error?.statusCode === 409) return json(res, 409, { error: error.message });
    audit(config, req, "backup.system-passphrase.save-failed", { passphrase: "<redacted>", error: redact(error?.code || "write failed") });
    return json(res, 500, { error: "Could not save the passphrase. Check that runtime/system-backup/ is writable by the console." });
  }
  audit(config, req, "backup.system-passphrase.save", { passphrase: "<redacted>", replaced: saved.replaced });
  return json(res, 200, { ok: true, saved: true, savedAt: saved.savedAt, replaced: saved.replaced });
}

async function systemBackupPassphraseRemoveRoute(req, res) {
  if (!applyMutationRateLimit(req, res, "backups.system.passphrase")) return;
  // Fail closed: a schedule with no key would fail every run without anyone
  // having asked for that.
  if (systemAutoBackupEnabled(config)) {
    return json(res, 409, { error: "Disable scheduled system backups before removing the saved passphrase." });
  }
  if (systemBackupInProgress(config)) {
    return json(res, 409, { error: "A system backup or restore is running. Remove the passphrase when it finishes." });
  }
  const result = removeSystemBackupPassphrase(config);
  audit(config, req, "backup.system-passphrase.remove", { removed: result.removed });
  return json(res, 200, { ok: true, saved: false, removed: result.removed });
}

async function backupAutoStatusRoute(res) {
  if (config.mockMode) return json(res, 200, { ...mockCommand("backupAutoStatus"), status: { ok: true, enabled: false, backupTime: "05:00", intervalHours: "", retentionDays: "0", retentionLabel: "No Retention Limit", timer: "" } });
  const result = await safeCommand("backupAutoStatus");
  return json(res, 200, { ...result, status: parseBackupAutoStatus(result) });
}

function includeRawStatus(url) {
  const value = String(url?.searchParams?.get("raw") ?? "").trim().toLowerCase();
  return !["0", "false", "no"].includes(value);
}

async function serverStatusRoute(res, url, session) {
  const body = config.mockMode ? buildServerStatusResponse(mockCommand("status"), { includeRaw: includeRawStatus(url) }) : await statusReads.status(url, { includeRaw: includeRawStatus(url) });
  return json(res, 200, statusBodyForSession(session, body));
}

async function readinessRoute(res, url) {
  if (config.mockMode) return json(res, 200, mockCommand("readiness"));
  return json(res, 200, await statusReads.readiness(url));
}

async function structuredVehiclesRoute(res) {
  if (config.mockMode) return json(res, 200, { vehicles: [] });
  const result = await runDune(config, buildDuneArgs("adminVehicleList"));
  return json(res, 200, {
    vehicles: parseVehicleList(result.stdout),
    stdout: result.stdout,
    stderr: result.stderr
  });
}

async function mapStatusRoute(res, url) {
  const results = config.mockMode
    ? {
        maps: mockCommand("mapsList"),
        services: mockCommand("servers"),
        readiness: mockCommand("readiness"),
        autoscaler: mockCommand("autoscalerStatus")
      }
    : Object.fromEntries(await Promise.all([
        ["maps", "mapsList"],
        ["services", "servers"],
        ["readiness", "readiness"],
        ["autoscaler", "autoscalerStatus"]
      ].map(async ([key, operation]) => [key, await safeCommand(operation, {}, statusCommandCache, {
        fresh: key === "services" || key === "readiness"
      })])));
  return json(res, 200, buildMapStatusResponse(results, { includeRaw: includeRawStatus(url) }));
}

async function mapsSpicefieldUpdateRoute(req, res, path) {
  const typeId = decodeURIComponent(path.split("/").pop());
  const body = await readJson(req);
  audit(config, req, "maps.spicefields.update", { typeId, columns: Object.keys(body || {}) });
  return dbJson(res, async () => {
    const result = await duneDb.updateSpicefieldType(db, typeId, body);
    if (result.row) result.persistence = persistSpicefieldOverride(config, result.row);
    return result;
  });
}

async function mapsChoamTerminalInstallRoute(req, res) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "maps.choam-terminals.install")) return;
  audit(config, req, "maps.choam-terminals.install", { tradeCenterKey: body.tradeCenterKey, dimensionIndex: body.dimensionIndex ?? null });
  return dbJson(res, () => installChoamTerminals(db, body));
}

// Preview only -- derives where a terminal would sit if it were placed at the
// character's position, and saves nothing.
//
// Returns quickly and is polled by the client rather than blocking: waiting for
// the game's row heartbeat can take up to ~2 minutes, which no HTTP request
// should hold open. The client passes back the baseline from its first call.
async function mapsChoamTerminalCaptureRoute(res, tradeCenterKey, playerId, params) {
  return dbJson(res, async () => {
    await duneDb.resolvePlayerTargetCached(db, playerId);
    const current = await duneDb.playerPosition(db, playerId);
    if (!current.capabilities?.position || !current.position) {
      return { supported: false, reason: current.reason || "That character has no stored position yet." };
    }
    const baseline = params.get("afterSerial")
      ? {
          serial: params.get("afterSerial"),
          x: params.get("afterX"), y: params.get("afterY"),
          z: params.get("afterZ"), yaw: params.get("afterYaw")
        }
      : null;
    const freshness = evaluateCaptureFreshness(baseline, current.position);
    return {
      supported: true,
      source: current.position,
      serial: String(current.position.serial ?? ""),
      ready: freshness.ready,
      state: freshness.state,
      movedUu: freshness.movedUu || 0,
      placement: derivePlacementFromPlayer(tradeCenterKey, current.position)
    };
  });
}

async function mapsChoamTerminalPositionSaveRoute(req, res) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "maps.choam-terminals.position")) return;
  audit(config, req, "maps.choam-terminals.position", { tradeCenterKey: body.tradeCenterKey });
  return dbJson(res, () => setChoamTerminalPosition(db, body));
}

async function mapsChoamTerminalPositionClearRoute(req, res) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "maps.choam-terminals.position-clear")) return;
  audit(config, req, "maps.choam-terminals.position-clear", { tradeCenterKey: body.tradeCenterKey });
  return dbJson(res, () => clearChoamTerminalPosition(db, body));
}

async function mapsChoamTerminalRemoveRoute(req, res) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "maps.choam-terminals.remove")) return;
  audit(config, req, "maps.choam-terminals.remove", { tradeCenterKey: body.tradeCenterKey, dimensionIndex: body.dimensionIndex ?? null });
  return dbJson(res, () => removeChoamTerminals(db, body));
}

async function exchangeConfigSaveRoute(req, res) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "exchange.config")) return;
  audit(config, req, "exchange.config", {
    botOwnerIds: Array.isArray(body?.botOwnerIds) ? body.botOwnerIds.length : 0,
    blacklistedOwnerIds: Array.isArray(body?.blacklistedOwnerIds) ? body.blacklistedOwnerIds.length : 0
  });
  try {
    return json(res, 200, saveExchangeConfig(config.repoRoot, body));
  } catch (error) {
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, { supported: false, ...payload.body });
  }
}

// ---- First-class Market Bot (console-managed seed/buyback) ----
//
// Same engine as the EDA Exchange Bot addon's scheduler bridge, but managed
// natively: schedules saved here are source:"console" (no installed addon or
// addon permission approval required — authorization is the RBAC action on
// these routes), and manual runs reuse the shared addonJobScheduler so a
// console-triggered sweep can never overlap an addon-scheduled one.

async function marketBuybackProbeRoute(req, res) {
  const body = await readJson(req);
  try {
    const result = await probeBuybackEligibility(config, db, body && typeof body === "object" ? body : {});
    audit(config, req, "exchange.market", { op: "buyback-probe", eligible: result.eligible, exchangeId: result.exchangeId, ok: true });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, "exchange.market", { op: "buyback-probe", ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function marketBuybackLogRoute(req, res) {
  try {
    return json(res, 200, readBuybackLog(config));
  } catch (error) {
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function marketBuybackLogRefreshRoute(req, res) {
  if (!applyMutationRateLimit(req, res, "exchange.market.buyback.log")) return;
  const body = await readJson(req);
  try {
    const result = await refreshBuybackLog(config, db, body && typeof body === "object" ? body : {});
    audit(config, req, "exchange.market", { op: "buyback-log", listings: result.entries?.length || 0, exchangeId: result.exchangeId, ok: true });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, "exchange.market", { op: "buyback-log", ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function marketBuybackLogClearRoute(req, res) {
  if (!applyMutationRateLimit(req, res, "exchange.market.buyback.log-clear")) return;
  try {
    const result = await clearBuybackLog(config);
    audit(config, req, "exchange.market", { op: "buyback-log-clear", ok: true });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, "exchange.market", { op: "buyback-log-clear", ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function marketScheduleSaveRoute(req, res, job) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, `exchange.market.${job}.schedule`)) return;
  const payload = body?.schedule && typeof body.schedule === "object" ? body.schedule : (body || {});
  try {
    const result = job === "seed" ? saveMarketSeedSchedule(config, payload) : saveMarketBuybackSchedule(config, payload);
    audit(config, req, "exchange.market", { op: `${job}-schedule`, enabled: result.enabled, intervalMinutes: result.intervalMinutes, exchangeId: result.exchangeId, ok: true });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, "exchange.market", { op: `${job}-schedule`, ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function marketRunNowRoute(req, res, job) {
  if (!applyMutationRateLimit(req, res, `exchange.market.${job}.run`)) return;
  try {
    const result = await addonJobScheduler.runNow({ trigger: "console", job });
    clearExchangeCache();
    audit(config, req, "exchange.market", { op: `${job}-run`, status: result.status, purchased: result.purchased, listingCount: result.listingCount, ok: true });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, "exchange.market", { op: `${job}-run`, ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

// Manual "unseed": remove the Market Bot's own NPC listings from one exchange
// without reseeding — the clear-market ability the EDA addon had before the
// bot became console-native. Probes read-only first and backs up only when
// there is something to remove.
async function marketUnseedRoute(req, res) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "exchange.market.seed.clear")) return;
  try {
    const result = await addonJobScheduler.runNow({ trigger: "console", job: "unseed", exchangeId: body?.exchangeId });
    clearExchangeCache();
    audit(config, req, "exchange.market", { op: "seed-clear", status: result.status, removedListings: result.removedListings, exchangeId: result.exchangeId, ok: true });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, "exchange.market", { op: "seed-clear", ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

// Bot-wide settings (safety backups, content packs, vendor-only buyback). Turning backups off requires the
// confirmation phrase, checked server-side in saveMarketBotSettings.
async function marketSettingsSaveRoute(req, res) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "exchange.market.settings")) return;
  try {
    const result = saveMarketBotSettings(config, body || {});
    audit(config, req, "exchange.market", { op: "settings", safetyBackups: result.safetyBackups, contentPacks: result.contentPacks, vendorOnlyBuyback: result.vendorOnlyBuyback, ok: true });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, "exchange.market", { op: "settings", ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

function marketSeedPlanCsvDownloadRoute(req, res, url) {
  try {
    const result = exportMarketSeedPlanCsv(config, url.searchParams.get("planId") || "");
    const filename = String(result.filename || "market-seed-plan.csv").replace(/[^A-Za-z0-9._-]/g, "_");
    res.writeHead(200, withSecurityHeaders({
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`
    }));
    // host-view: scrubbed
    res.end(textForViewer(req.authSession, result.csv));
  } catch (error) {
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function marketSeedPlanCsvUploadRoute(req, res) {
  if (!applyMutationRateLimit(req, res, "exchange.market.plans.csv")) return;
  try {
    const form = await readMultipartForm(req, Math.min(config.maxUploadBytes, 10 * 1024 * 1024));
    const file = form.files.find((entry) => entry.fieldName === "file") || form.files[0];
    if (!file?.content?.length) return json(res, 400, { error: "Select a CSV file to import as a seed plan." });
    const fileName = basename(file.fileName || "seed-plan.csv");
    const csvText = decodeSeedPlanCsvUpload(file.content, fileName);
    const result = importMarketSeedPlanFromCsv(config, {
      csvText,
      name: form.fields.name,
      planId: form.fields.planId,
      fileName
    });
    audit(config, req, "exchange.market", { op: "seed-plan-import", planId: result.id, name: result.name, rows: result.rows, ok: true });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, "exchange.market", { op: "seed-plan-import", ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function marketSeedPlanActiveRoute(req, res) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "exchange.market.plans.active")) return;
  try {
    const plans = setActiveMarketSeedPlan(config, body?.planId);
    audit(config, req, "exchange.market", { op: "seed-plan-active", planId: plans.activePlanId, ok: true });
    return json(res, 200, plans);
  } catch (error) {
    audit(config, req, "exchange.market", { op: "seed-plan-active", ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function marketSeedPlanRenameRoute(req, res) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "exchange.market.plans.name")) return;
  try {
    const plans = renameMarketSeedPlan(config, body?.planId, body?.name);
    audit(config, req, "exchange.market", { op: "seed-plan-rename", planId: body?.planId, name: body?.name, ok: true });
    return json(res, 200, plans);
  } catch (error) {
    audit(config, req, "exchange.market", { op: "seed-plan-rename", ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function marketSeedPlanSaveAsRoute(req, res) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "exchange.market.plans.save-as")) return;
  try {
    const result = saveMarketSeedPlanAs(config, { planId: body?.planId, name: body?.name });
    audit(config, req, "exchange.market", { op: "seed-plan-save-as", sourcePlanId: body?.planId, planId: result.id, name: result.name, rows: result.rows, ok: true });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, "exchange.market", { op: "seed-plan-save-as", ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

function exchangeOwnerFilters() {
  const { botOwnerIds, blacklistedOwnerIds, includeNpcBroker } = readExchangeConfig(config.repoRoot);
  return { botOwnerIds, blacklist: blacklistedOwnerIds, includeNpcBroker };
}

// Merged, display-ready view of the bot's item catalog: the bundled plan's
// rows plus any admin-added newItems, annotated with override/unsafe state.
// Unlike the seed/buyback merge (which drops unsafe/disabled rows so the bot
// never lists them), this view keeps every row visible so an admin can see
// and re-enable a disabled item.
function buildBotItemRows(plan, overrides, unsafeIds, metadata, pricing) {
  const overrideMap = overrides.overrides || {};
  const unsafeSet = new Set(unsafeIds);
  const rows = plan.rows.map((row) => {
    const o = getOverrideRow(overrideMap, row.templateId, row.qualityLevel);
    const meta = metadata.get(row.templateId);
    return {
      templateId: row.templateId,
      displayName: meta?.name || row.templateId,
      category: meta?.category || "",
      qualityLevel: row.qualityLevel,
      price: o?.price ?? row.price,
      listings: o?.listings ?? row.listings,
      enabled: isRowEnabled(overrideMap, row),
      planPrice: row.price,
      planListings: row.listings,
      planEnabled: row.enabled !== false,
      stackSize: row.stackSize,
      ...pricing({ ...row, price: o?.price ?? row.price }),
      overridden: Boolean(o),
      isNew: false,
      unsafe: unsafeSet.has(row.templateId)
    };
  });
  const planKeys = new Set(plan.rows.map((row) => `${row.templateId}\0${row.qualityLevel}`));
  for (const [templateId, item] of Object.entries(overrides.newItems || {})) {
    if (planKeys.has(newItemKey(templateId, item))) continue;
    rows.push({
      templateId,
      displayName: item.name,
      category: item.category,
      qualityLevel: item.qualityLevel,
      price: item.price,
      listings: item.listings,
      enabled: item.enabled !== false,
      stackSize: item.stackSize,
      ...pricing({ templateId, kind: item.kind, qualityLevel: item.qualityLevel, categoryMask: item.categoryMask, price: item.price }),
      overridden: false,
      isNew: true,
      unsafe: unsafeSet.has(templateId)
    });
  }
  return rows.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

async function marketItemsListRoute(res) {
  try {
    const status = await marketBotStatus(config, db);
    if (!status.capabilities.exchangeMarket) {
      return json(res, 200, { capabilities: { exchangeMarket: false }, rows: [], reason: status.reason });
    }
    const revision = marketItemsRevision(config);
    const plan = loadMarketSeedPlan(config);
    const overrides = readMarketItemOverrides(config.repoRoot);
    const unsafeIds = readUnsafeTemplateIds(config.repoRoot);
    const contentByTemplate = readContentByTemplate(config.repoRoot);
    const vendorOnly = new Set(readVendorOnlyTemplateIds(config.repoRoot));
    // Price rows exactly like a reseed would: same merged plan, same schedule.
    const seedSchedule = readSeedSchedule(config);
    const seedPlan = mergeMarketSeedPlanWithOverrides(plan, overrides, readExcludedTemplateIds(config));
    const unitPrice = createListedMarketUnitPrice(seedPlan, seedSchedule);
    const priceFactor = createListedPriceFactor(seedPlan, seedSchedule);
    const pricing = (row) => ({ inGamePrice: unitPrice(row), priceFactor: priceFactor(row) });
    // The live comparison is optional: the editor must open without it.
    const playerPrices = await exchangePlayerPrices(db, {
      ...exchangeOwnerFilters(),
      repoRoot: config.repoRoot
    }).catch(() => new Map());
    const rows = buildBotItemRows(plan, overrides, unsafeIds, duneDb.adminItemMetadata(), pricing)
      .map((row) => ({
        ...row,
        icon: itemImagePath(config.repoRoot, row.templateId),
        playerPrice: playerPrices.get(`${row.templateId}\0${row.qualityLevel}`) ?? null,
        content: contentByTemplate.get(row.templateId) || "",
        ...(vendorOnly.has(row.templateId) ? { vendorOnly: true } : {})
      }));
    return json(res, 200, { capabilities: { exchangeMarket: true }, rows, revision, contentPacks: marketContentPackStatus(config) });
  } catch (error) {
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

function marketItemsCatalogRoute(res, url) {
  try {
    const rows = listBotItemCatalogPickerItems(config.repoRoot, {
      q: url.searchParams.get("q") || "",
      category: url.searchParams.get("category") || ""
    });
    return json(res, 200, { rows });
  } catch (error) {
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function marketItemsSaveRoute(req, res) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "exchange.market.items")) return;
  const overrideCount = Object.keys(body?.overrides || {}).length;
  const newItemCount = Object.keys(body?.newItems || {}).length;
  try {
    if (body?.revision !== undefined && body.revision !== marketItemsRevision(config)) {
      return json(res, 409, { error: "The market plan or saved items changed. Review or discard your unsaved changes and reload the current items." });
    }
    const result = saveMarketItemOverrides(config.repoRoot, body && typeof body === "object" ? body : {});
    audit(config, req, "exchange.market", { op: "items-save", overrideCount, newItemCount, ok: true });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, "exchange.market", { op: "items-save", ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function safeCommand(operation, payload = {}, cache = readCommandCache, cacheOptions = {}) {
  try {
    const args = buildDuneArgs(operation, payload);
    const result = await cache.run(JSON.stringify(args), () => runDune(config, args), cacheOptions);
    return { operation, stdout: result.stdout, stderr: result.stderr, exitCode: result.code };
  } catch (error) {
    return { operation, stdout: redact(error.stdout || ""), stderr: redact(error.stderr || error?.message || "Unexpected error."), exitCode: error.code || 1 };
  }
}

// Single writer per Console process. Hold the slot through the backup and the SQL promise.
let databaseWriteInProgress = false;

async function databaseQuery(req, res) {
  const body = await readJson(req);
  const query = String(body.query || "");
  // BEFORE the classification below: isReadOnlySql answers "does this start
  // with a read keyword", so "" answers no and classifies as a WRITE, taking a
  // full pre-write backup before runSql rejects it. Empty input submitted in a
  // loop therefore ran pg_dump at the mutation limiter's ceiling.
  if (!hasExecutableStatement(query)) {
    return json(res, 400, { error: "Enter a SQL query to run." });
  }
  // Classified ONCE, and every decision below reads this one value. Calling
  // isReadOnlySql again per decision would let the authorization answer and the
  // execution answer disagree about the same string.
  const readOnly = isReadOnlySql(query);
  // The route resolved to database:query, which is read-shaped and granted as
  // such. Write SQL down this same route is a different privilege and needs
  // database:execute on top. First, so an unauthorized write never reaches the
  // rate-limit tick or the backup spawn below.
  if (!readOnly && !requireAction(req, res, "database:execute")) return;
  if (!readOnly && databaseWriteInProgress) {
    audit(config, req, "database.query", { readOnly, refused: true, reason: "write_in_progress" });
    return json(res, 409, { error: "Another write statement is still running. Wait for it to finish before running another write." });
  }
  if (!readOnly && !applyMutationRateLimit(req, res, "database.query.write")) return;
  if (!readOnly) databaseWriteInProgress = true;
  try {
    if (!config.mockMode && !readOnly) {
      await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "destructive-sql" } });
    }
    audit(config, req, "database.query", { readOnly, destructive: !readOnly });
    // Read queries still run in a PostgreSQL READ ONLY transaction.
    return await dbJson(res, () => duneDb.runSql(db, query, !readOnly, { enforceReadOnly: true }));
  } finally {
    if (!readOnly) databaseWriteInProgress = false;
  }
}

async function databaseExport(req, res) {
  const body = await readJson(req);
  const query = String(body.query || "");
  if (!isReadOnlySql(query)) {
    return json(res, 400, { error: "Export Query JSON supports read-only SELECT, WITH, SHOW, and EXPLAIN queries. Use Run Query for database writes." });
  }
  audit(config, req, "database.export", {});
  const content = await duneDb.exportRows(db, query);
  res.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "content-disposition": "attachment; filename=\"query-export.json\""
  });
  // host-view: scrubbed
  res.end(jsonTextForViewer(req.authSession, content));
}

async function databaseRowUpdate(req, res, path) {
  const parts = path.split("/");
  const schema = decodeURIComponent(parts[4]);
  const table = decodeURIComponent(parts[5]);
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, `database.row-update:${schema}.${table}`)) return;
  audit(config, req, "database.row-update", { schema, table, columns: Object.keys(body.values || {}) });
  return dbJson(res, () => duneDb.updateTableRow(db, schema, table, body.rowId, body.values));
}

async function databasePasswordRoute(req, res) {
  const body = await readJson(req);
  const password = validateDatabasePassword(body.password);
  if (process.env.ADMIN_DATABASE_URL) {
    return json(res, 400, { error: "Database password changes are unavailable while ADMIN_DATABASE_URL is set. Update the connection URL instead." });
  }
  await duneDb.changeDunePassword(db, password);
  await updateEnvFileValue("DUNE_DB_PASSWORD", password);
  process.env.DUNE_DB_PASSWORD = password;
  const previousDb = db;
  db = createDb(config);
  try { await previousDb.close(); } catch {}
  audit(config, req, "database.change-password", { user: "dune", password: "<redacted>" });
  return json(res, 202, { ok: true, user: "dune", task: startTask(req, "server", "restartAll", {}) });
}

function validateDatabasePassword(value) {
  const password = String(value || "");
  if (password.length < 4) {
    const error = new Error("Database password must be at least 4 characters.");
    error.statusCode = 400;
    throw error;
  }
  if (password.length > 256 || /[\r\n\0]/.test(password)) {
    const error = new Error("Database password contains unsupported characters.");
    error.statusCode = 400;
    throw error;
  }
  return password;
}

async function adminPasswordRoute(req, res) {
  const session = req.authSession;
  const auditUrl = sanitizedUrl(req, "/api/settings/admin-password");
  const ACTION = "settings.change-admin-password";
  const actor = { tier: session?.tier || "owner", userId: session?.userId || "local-owner" };
  // Same deny() shape as the sibling regenerate route.  extracted the
  // shared preamble so the two routes would behave identically and then stopped
  // at this caller's edges: these three pre-proof refusals audited nothing,
  // while the sibling routed the equivalent cases through its own deny().
  const deny = (status, payload, reason) => {
    audit(config, auditUrl, ACTION, { ok: false, ...actor, reason });
    return json(res, status, payload);
  };
  const body = await readJson(req);
  // readJson returns raw JSON.parse output, so a literal `null` body used to
  // throw a TypeError and surface as a 500 with an internal JS message.
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return deny(400, { error: "Request body must be a JSON object." }, "malformed_body");
  }
  if (config.authDisabled) {
    return deny(400, { error: "Login password changes are unavailable while admin authentication is disabled." }, "auth_disabled");
  }
  if (config.adminPasswordEnvManaged) {
    return deny(400, { error: "The login password is managed by ADMIN_PASSWORD. Update the environment value instead." }, "env_managed");
  }
  // #595: validated BEFORE requireFreshTier3Proof, not after -- validation is
  // pure (no state change), while the proof step consumes the current TOTP
  // code (recordSuccess burns it for the 30s step). Validating first means a
  // rejected newPassword (13-char/character-class failure) never burns a
  // code the operator would otherwise need to wait a full step to reuse.
  const password = validateAdminPassword(body.newPassword);
  // RFC §2.3/§5 ( phase 6): rotation requires fresh proof of the CURRENT
  // Tier 3 credential from the acting session, not just the existing cookie.
  // requireEnrolled:false -- with no factor yet there is nothing to prove, so
  // the password alone is the whole credential.
  const proof = await requireFreshTier3Proof(req, res, body, {
    auditUrl, action: ACTION, actor, requireEnrolled: false,
  });
  if (!proof.ok) return;
  writeTextAtomic(config.adminPasswordFile, `${password}\n`);
  config.adminPassword = password;
  // Every password/TOTP-authenticated session ends -- the acting one too, as
  // upstream's password change does -- and the cookie is cleared so the owner
  // signs in again with the new password. Scoped to those sessions (RFC
  // section 2.3/5): Discord and passkey sessions do not depend on the
  // password and are untouched.
  const sessionsRevoked = auth.invalidatePasswordSessions();
  endSessionsForSecurityChange(auditUrl, "admin_password_changed"); // Discord sessions too: the acting one signs in again
  clearSessionCookie(res, config);
  audit(config, auditUrl, ACTION, { ok: true, ...actor, password: "<redacted>" });
  audit(config, auditUrl, "auth.password-changed.sessions-revoked", { ...actor, count: sessionsRevoked });
  if (body.revokeAllKeys === true) {
    try {
      const count = await apiKeys.revokeAll();
      audit(config, auditUrl, "settings.api-keys-revoke-all", { count });
    } catch {
      audit(config, auditUrl, "settings.api-keys-revoke-all", { ok: false });
      return json(res, 500, { error: "Password changed. API keys could not be revoked. Sign in again and review API Keys." });
    }
  }
  return json(res, 200, { ok: true, sessionsRevoked });
}

async function recoveryCodesRegenerateRoute(req, res) {
  // Fail closed on session/CSRF regardless of where this route is registered
  //. Its only authentication used to be its physical position below the
  // central gate: moving the registration line up beside the other
  // /api/auth/2fa/... routes made it answer unauthenticated POSTs with 10 live
  // recovery codes, with the whole suite still green.
  const session = auth.requireAuth(req, res);
  if (!session) return;
  // Sanitized URL, never the raw req: audit() writes req.url verbatim
  // including any query string, and redactValue only inspects `detail`.
  const auditUrl = sanitizedUrl(req, "/api/auth/2fa/recovery-codes/regenerate");
  const ACTION = "settings.recovery-codes-regenerated";
  // Identify WHO acted: two structurally different principals reach this
  // route -- the local password/TOTP owner (empty userId) and a Discord-OAuth
  // owner -- and without this a compromised Discord owner rotating the local
  // sheet is indistinguishable from the real operator.
  const actor = { tier: session.tier || "owner", userId: session.userId || "local-owner" };
  const deny = (status, payload, detail, headers) => {
    audit(config, auditUrl, ACTION, { ok: false, ...actor, ...detail });
    return json(res, status, payload, headers || {});
  };

  // Config guards first: they reject without reading the body at all, and on
  // the default configuration (flag off) that is the only reachable outcome.
  if (config.authDisabled) {
    return deny(400, { error: "Recovery codes are unavailable while admin authentication is disabled." }, { reason: "auth_disabled" });
  }
  if (!config.consoleTotpEnabled) {
    // Deliberately does NOT claim "there are no recovery codes": a sheet
    // enrolled before the flag was turned off is still on disk and valid again
    // the moment it returns.
    return deny(400, { error: "Two-factor authentication is not enabled on this console, so recovery codes cannot be regenerated. If codes were issued before it was disabled, they remain on disk and become valid again if it is re-enabled." }, { reason: "totp_disabled" });
  }

  const body = await readJson(req);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return deny(400, { error: "Request body must be a JSON object." }, { reason: "malformed_body" });
  }

  // requireEnrolled:true -- unlike rotation, there is nothing to regenerate
  // without a factor, so "not configured" is a refusal rather than a skip.
  const proof = await requireFreshTier3Proof(req, res, body, {
    auditUrl, action: ACTION, actor, requireEnrolled: true,
  });
  if (!proof.ok) return;

  try {
    const result = await secondFactor.regenerateRecoveryCodes();
    if (!result.ok) {
      // not_configured: the factor was cleared between isConfigured() and here.
      return deny(409, { error: "Two-factor setup changed while regenerating. Sign in again, then retry." }, { reason: result.reason });
    }
    // healedRollback records whether THIS regeneration was the remedy for a
    // detected restore-rollback. Without it the audit log cannot
    // distinguish the fix the startup banner told the operator to perform from
    // a routine rotation -- which is exactly the question asked after a restore.
    audit(config, auditUrl, "settings.recovery-codes-regenerated", {
      ok: true, ...actor, count: result.codes.length, healedRollback: Boolean(result.healedRollback),
    });
    // Returned once, for the frontend's existing "I have saved these codes"
    // acknowledgment gate. Never retrievable again -- only the digests
    // are persisted -- so tell every cache and proxy in the path not to keep it.
    return json(res, 200, { ok: true, recoveryCodes: result.codes }, {
      "cache-control": "no-cache, no-store, must-revalidate",
      pragma: "no-cache",
      expires: "0",
    });
  } catch (err) {
    if (err?.name === "SecondFactorCorruptError" || err?.name === "SecondFactorVersionError") {
      return secondFactorUnavailable(res, auditUrl, req, err, ACTION, actor);
    }
    throw err;
  }
}

async function realtimeRoute(res, action) {
  try {
    return json(res, 200, await action(), { "cache-control": "no-store" });
  } catch (error) {
    if (error instanceof RealtimeError) return json(res, error.status, { available: false, error: error.message, [PUBLIC_ERROR]: true });
    throw error;
  }
}

async function encryptedApiRoute(res, action) {
  try {
    return json(res, 200, await action(), { "cache-control": "no-store" });
  } catch (error) {
    if (error instanceof EncryptedApiError) return json(res, error.status, { error: error.message, [PUBLIC_ERROR]: true });
    throw error;
  }
}

// A stream outlives the request that authorized it, so the key (or browser
// session) is checked again every few seconds: disabling, expiring or revoking
// the key, or removing its Realtime Data / Players scope, takes effect on the
// open stream too.
function streamAccess(req) {
  const current = () => {
    if (!req.authApiKey) {
      // peekSession does not renew the idle expiry: an open stream must not
      // keep an abandoned browser login alive.
      const session = auth.peekSession(req);
      return session ? { session, key: null } : null;
    }
    const bearer = apiKeys.authenticate(req);
    return bearer && !bearer.error ? { session: bearer.session, key: bearer.key } : null;
  };
  const may = (action) => {
    const now = current();
    if (!now || !evaluate(now.session, action)) return false;
    return !now.key || apiKeys.allows(now.key, action);
  };
  return may;
}

function guardStream(req, res, action) {
  const allowed = streamAccess(req);
  const timer = setInterval(() => {
    if (!allowed(action)) res.destroy();
  }, 5000);
  timer.unref();
  res.once("close", () => clearInterval(timer));
}

function realtimeStreamRoute(req, res) {
  const principal = req.authApiKey ? `apikey:${req.authApiKey.id}` : `session:${req.authSession?.id || "unknown"}`;
  const may = streamAccess(req);
  // The session id is half of the login cookie: never write it to the audit log.
  // audit() already records who the caller is; a key's id is not a secret.
  audit(config, req, "realtime.stream-open", req.authApiKey ? { apiKey: req.authApiKey.id } : {});
  realtime.stream(req, res, {
    principal,
    allowPlayers: () => may("players:read"),
    stillAllowed: () => may("realtime:read")
  });
}

async function webhookSettingsRoute(req, res) {
  try {
    const result = webhookNotifier.save(await readJson(req));
    audit(config, req, "settings.webhooks-updated", {
      count: result.webhooks.length,
      webhooks: result.webhooks.map((hook) => ({ id: hook.id, name: hook.name, type: hook.type, enabled: hook.enabled, events: hook.events }))
    });
    return json(res, 200, result);
  } catch (error) {
    return json(res, webhookErrorStatus(error), { error: redact(error?.message || "Webhook settings could not be saved.") });
  }
}

// readJson throws a bare SyntaxError for a malformed body: that is the
// client's mistake (400), not a server fault.
function webhookErrorStatus(error) {
  return error instanceof SyntaxError ? 400 : error?.statusCode || 500;
}

async function webhookTestRoute(req, res) {
  if (!applyMutationRateLimit(req, res, "settings.webhook-test")) return;
  try {
    const body = await readJson(req);
    const result = await webhookNotifier.sendTest(String(body?.id || ""));
    audit(config, req, "settings.webhook-test", { id: String(body?.id || ""), ok: result.ok, status: result.status });
    return json(res, 200, result);
  } catch (error) {
    return json(res, webhookErrorStatus(error), { error: redact(error?.message || "Test message could not be sent.") });
  }
}

async function realtimeAgentRoute(res, action) {
  try {
    return json(res, 200, await action(), { "cache-control": "no-store" });
  } catch (error) {
    if (error instanceof RealtimeAgentError) return json(res, error.status, { error: error.message, [PUBLIC_ERROR]: true });
    throw error;
  }
}

async function realtimeAgentToggleRoute(req, res) {
  const body = await readJson(req);
  return realtimeAgentRoute(res, async () => {
    const status = await realtimeAgent.setEnabled(body?.enabled, { confirmed: body?.confirmed });
    audit(config, req, body.enabled ? "settings.realtime-agent-install" : "settings.realtime-agent-remove", { running: status.running });
    return status;
  });
}

async function encryptedApiToggleRoute(req, res) {
  const body = await readJson(req);
  return encryptedApiRoute(res, async () => {
    const status = await encryptedApi.setEnabled(body?.enabled);
    audit(config, req, body.enabled ? "settings.encrypted-api-enable" : "settings.encrypted-api-disable", { port: status.port });
    return status;
  });
}

// Owner-initiated TOTP enrollment (RFC §4, made opt-in per issue #665): a
// normal, already-authenticated owner session proves the current password,
// then gets the SAME short-lived enroll-scope session /api/auth/login used to
// mint automatically before this change. /api/auth/2fa/setup and /confirm are
// unaware of the difference -- only the trigger moved, not the mechanics.
async function totpEnableRoute(req, res) {
  const session = auth.requireAuth(req, res);
  if (!session) return;
  const auditUrl = sanitizedUrl(req, "/api/auth/2fa/enable");
  const ACTION = "settings.totp-enable-started";
  const actor = { tier: session.tier || "owner", userId: session.userId || "local-owner" };
  const deny = (status, payload, detail, headers) => {
    audit(config, auditUrl, ACTION, { ok: false, ...actor, ...detail });
    return json(res, status, payload, headers || {});
  };
  if (config.authDisabled) {
    return deny(400, { error: "Two-factor authentication is unavailable while admin authentication is disabled." }, { reason: "auth_disabled" });
  }
  if (!config.consoleTotpEnabled) {
    return deny(400, { error: "Two-factor authentication is not available on this console." }, { reason: "totp_unavailable" });
  }
  const body = await readJson(req);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return deny(400, { error: "Request body must be a JSON object." }, { reason: "malformed_body" });
  }
  let configured;
  try {
    configured = await secondFactor.isConfigured();
  } catch (err) {
    return secondFactorUnavailable(res, auditUrl, req, err, ACTION, actor);
  }
  if (configured) {
    return deny(409, { error: "Two-factor authentication is already enabled. Disable it first to set up a new authenticator." }, { reason: "already_configured" });
  }
  // requireEnrolled:false -- nothing is enrolled yet, so the password alone is
  // the whole credential to prove (same reasoning as password rotation).
  const proof = await requireFreshTier3Proof(req, res, body, {
    auditUrl, action: ACTION, actor, requireEnrolled: false,
  });
  if (!proof.ok) return;
  // Preserve the owner's availability choice across host/Console restarts.
  // Do this before enrollment starts so a failed config write cannot hide
  // recovery codes after a factor has already been activated.
  await updateEnvFileValue("CONSOLE_TOTP_ENABLED", "1");
  const enrollSession = auth.makeSession({ tier: "enroll", scope: "enroll", ttlMs: config.enrollmentSessionTtlMs, renewable: false });
  // Bind completion/cancellation to the still-valid owner that proved the
  // password; revoked or expired owners cannot be restored by an old QR.
  auth.readSessionById(enrollSession.id).enrollmentParentId = session.id;
  setSessionCookie(res, enrollSession, config, { maxAgeSeconds: Math.floor(config.enrollmentSessionTtlMs / 1000) });
  audit(config, auditUrl, ACTION, { ok: true, ...actor });
  return json(res, 200, { enrollmentRequired: true, csrfToken: enrollSession.csrf });
}

// Owner-initiated TOTP removal (issue #665's other half -- opt-in implies
// being able to opt back out, not just in). Requires fresh password+TOTP
// proof, exactly like recovery-code regeneration, then wipes the second-
// factor store outright (secondFactor.clear() -- the same documented
// total-loss reset RFC §3.4 already describes).
async function totpDisableRoute(req, res) {
  const session = auth.requireAuth(req, res);
  if (!session) return;
  const auditUrl = sanitizedUrl(req, "/api/auth/2fa/disable");
  const ACTION = "settings.totp-disabled";
  const actor = { tier: session.tier || "owner", userId: session.userId || "local-owner" };
  const deny = (status, payload, detail, headers) => {
    audit(config, auditUrl, ACTION, { ok: false, ...actor, ...detail });
    return json(res, status, payload, headers || {});
  };
  if (config.authDisabled) {
    return deny(400, { error: "Two-factor authentication is unavailable while admin authentication is disabled." }, { reason: "auth_disabled" });
  }
  if (!config.consoleTotpEnabled) {
    return deny(400, { error: "Two-factor authentication is not enabled on this console." }, { reason: "totp_disabled" });
  }
  const body = await readJson(req);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return deny(400, { error: "Request body must be a JSON object." }, { reason: "malformed_body" });
  }
  // The zero-2FA guard. Enforced HERE, at the single point every
  // disable path reaches (the guided offer screen and the always-available
  // fallback-section form both call this same route) -- a guard living
  // only in the guided offer's own UI would leave this route itself reachable
  // directly, bypassing it entirely. Only fires when Discord OAuth is
  // configured but its own MFA requirement doesn't cover this session's
  // tier -- disabling with NO Discord OAuth configured at all is the
  // ordinary, always-acceptable password-only state and is not gated.
  // Soft: an explicit acknowledgeNoOtherFactor:true in a resubmitted request
  // proceeds anyway -- this is a nudge against an accidental zero-factor
  // state, not a hard security boundary (an operator may have a considered
  // reason to run with none).
  // Every OTHER real gate on Discord OAuth's live state
  // (see /api/auth/state, the start/callback routes) checks
  // discordOAuthSoftDisabledInProcess alongside the boot-time config value --
  // this check used only the stale snapshot. Not a security gap (the
  // in-process flag only ever narrows availability further, so this could
  // only ever show the warning when Discord sign-in is ALREADY effectively
  // disabled, never miss it) but a real, confusing inconsistency: an owner
  // who just disabled/forgot Discord OAuth in this same process, before a
  // restart, would still see "Discord sign-in doesn't require Discord's own
  // two-factor for your role" naming a credential source that is no longer
  // actually live.
  if (config.discordOAuthConfigured && !discordOAuthSoftDisabledInProcess && !config.discordOAuthRequireMfaTiers.includes(actor.tier) && !body.acknowledgeNoOtherFactor) {
    return deny(409, {
      zeroFactorWarning: true,
      error: "Disabling this will leave your console with no two-factor authentication anywhere -- Discord sign-in doesn't require Discord's own two-factor for your role."
    }, { reason: "zero_factor_warning" });
  }
  // requireEnrolled:true -- nothing to disable without an existing factor.
  const proof = await requireFreshTier3Proof(req, res, body, {
    auditUrl, action: ACTION, actor, requireEnrolled: true,
  });
  if (!proof.ok) return;
  try {
    await secondFactor.clear();
  } catch (err) {
    return secondFactorUnavailable(res, auditUrl, req, err, ACTION, actor);
  }
  audit(config, auditUrl, ACTION, { ok: true, ...actor });
  // Scoped invalidation, same as a password rotation (RFC §2.3/§5): every
  // OTHER password/TOTP session is revoked so a still-open session elsewhere
  // can't silently keep operating under credentials this session just weakened
  // without ever re-proving the new state.
  const sessionsRevoked = auth.invalidatePasswordSessions(session.id);
  endSessionsForSecurityChange(auditUrl, "second_factor_disabled", session, res);
  audit(config, auditUrl, "auth.totp-disabled.sessions-revoked", { ...actor, count: sessionsRevoked });
  return json(res, 200, { ok: true, sessionsRevoked });
}

// Tier 1 -> 3 removal (soft-disable / re-enable / forget). This is
// the SINGLE source of truth for "what fields make up Discord OAuth config"
// -- every route below derives its field list from this, never a
// hand-maintained duplicate (a hand-kept list can undercount the .env keys and
// omit the Client Secret entirely: it is not an .env key -- see
// discordOAuthSecretFile below). Every caller reads the same list.
const DISCORD_OAUTH_ENV_FIELDS = [
  "DISCORD_OAUTH_CLIENT_ID",
  "DISCORD_OAUTH_REDIRECT_URI",
  "DISCORD_HOME_GUILD_ID",
  "DISCORD_CONSOLE_ADMIN_ROLE_IDS",
  "DISCORD_CONSOLE_MODERATOR_ROLE_IDS",
  "DISCORD_CONSOLE_PLAYER_ROLE_IDS",
  "DISCORD_OAUTH_REQUIRE_MFA_TIERS",
  "DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP",
  "DISCORD_OAUTH_OWNER_ALLOWLIST",
];
function discordOAuthSecretFile() {
  return resolve(config.secretsDir, "discord-oauth-client-secret.txt");
}

// config.discordOAuthConfigured/AppConfigured are
// plain properties computed once at process boot from process.env -- writing
// DISCORD_OAUTH_DISABLED=1 to .env is real, but invisible to THIS running
// process until it restarts. Restart is triggered by a *separate*,
// best-effort client call (consoleRestart.ts's own follow-up POST to
// /api/setup/discord-restart) made only after this route's response is
// already back in the browser -- a closed tab, dropped connection, or a
// failed restart leaves Discord sign-in fully live in the still-running
// process, with no visible indication anywhere that the intended lockout
// never took effect. Reordering the shared restart script (docker compose
// build before/after docker rm -f) was considered and rejected: that
// function is also used by the web-port change and first-time-setup
// restarts, where minimizing downtime during the build is the right
// tradeoff -- changing it globally would trade a security gap here for
// unnecessary downtime there. Instead, this flag makes the security
// property hold synchronously, in-process, for the remainder of THIS
// process's life, independent of whether any restart ever completes:
// checked at the exact two points (start/callback below) that would
// otherwise use the stale boot-time config to grant Discord-authenticated
// access.
let discordOAuthSoftDisabledInProcess = false;

// "A saved change needs a console restart" (#1786). The save routes set it, so
// it does not depend on the browser's follow-up request and every signed-in
// administrator sees it through /api/auth/me. In memory: a restart clears it.
let consoleRestartPending = null;
// The follow-up restart request cannot always carry a session: disabling
// Discord sign in ends the Discord session that made the change. So the routes
// that proved who is asking (the fresh password check on disable and forget)
// hand back a random token that asks for this one restart, once, for 15
// minutes. Only its hash is kept. It can do nothing else.
const consoleRestartTokens = createRestartTokens();
// Wrong tokens per address per minute before the route answers 429.
const RESTART_TOKEN_FAILURES_PER_MINUTE = 10;
const restartTokenFailureLimiter = createApiKeyRateLimiter({ globalMaxRequests: RESTART_TOKEN_FAILURES_PER_MINUTE * 200 });
// Marks the restart pending for everyone who may read settings. The one-time token is
// issued only to an actor who may also call the restart route (settings:write): an
// operator-widened policy that gives a non-owner tier "enable-discord-oauth" must not
// hand that tier a restart that bypasses the settings:write gate.
function markConsoleRestartPending(reason, actorSession) {
  consoleRestartPending = { since: new Date().toISOString(), reason };
  if (!actorSession || !evaluate(actorSession, "settings:write")) {
    consoleRestartTokens.revoke();
    return undefined;
  }
  return consoleRestartTokens.issue({ tier: actorSession.tier, userId: actorSession.userId });
}
// Distinct from the flag above.
// Forget is destructive (deletes the Client Secret file, clears guild/role
// .env fields) and Enable deliberately requires no fresh credential proof
// at all (restoring a mere pause can never strand the session -- see
// discordOAuthEnableRoute's own comment). Without this separate flag, Enable's
// "is it currently disabled" check was satisfied by Forget's own
// discordOAuthSoftDisabledInProcess=true too, so calling Enable during
// Forget's restart window silently reversed the wipe with zero proof --
// Discord sign-in came back live using config.discordOAuthClientSecret,
// still cached at boot and unaffected by the secret file's deletion. Set by
// Forget, checked by Enable, and never cleared except by an actual restart
// (a genuine re-setup is the only way back after a real Forget).
let discordOAuthForgottenInProcess = false;

async function discordOAuthDisableRoute(req, res) {
  const session = auth.requireAuth(req, res);
  if (!session) return;
  const auditUrl = sanitizedUrl(req, "/api/settings/discord-oauth/disable");
  const ACTION = "settings.discord-oauth-disabled";
  const actor = { tier: session.tier || "owner", userId: session.userId || "local-owner" };
  const deny = (status, payload, detail, headers) => {
    audit(config, auditUrl, ACTION, { ok: false, ...actor, ...detail });
    return json(res, status, payload, headers || {});
  };
  if (!config.discordOAuthConfigured) {
    return deny(400, { error: "Discord sign-in is not currently configured, so there is nothing to disable." }, { reason: "not_configured" });
  }
  const body = await readJson(req);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return deny(400, { error: "Request body must be a JSON object." }, { reason: "malformed_body" });
  }
  // requireEnrolled:false, same reasoning as password rotation -- this proves
  // the acting session knows the Tier 3 password, not that TOTP exists. The
  // reason for requiring this proof at all is NOT Tier 3 credential
  // integrity (this route never touches the password/TOTP credential) -- it
  // is a self-lockout guard: Tier 3 can never be removed (RFC's own
  // permanent-fallback guarantee), so the one real risk here is the ACTING
  // session not actually knowing the password it is about to become solely
  // dependent on. Reusing requireFreshTier3Proof for a different rationale
  // than its other callers, deliberately.
  const proof = await requireFreshTier3Proof(req, res, body, {
    auditUrl, action: ACTION, actor, requireEnrolled: false,
  });
  if (!proof.ok) return;
  // Immediate, synchronous cutoff -- see discordOAuthSoftDisabledInProcess's
  // own comment. Set BEFORE the .env write returns, so there is no window
  // (not even one dependent on the write or the restart) where this process
  // still accepts Discord sign-in after this route has already responded
  // "disabled."
  discordOAuthSoftDisabledInProcess = true;
  auth.invalidateDiscordSessions(); // a Discord session must not outlive "Disable Discord sign-in"
  sessionRevalidator.forgetAll();
  endSessionsForSecurityChange(auditUrl, "discord_sign_in_disabled", session, res);
  await updateEnvFileValue("DISCORD_OAUTH_DISABLED", "1");
  audit(config, auditUrl, ACTION, { ok: true, ...actor });
  return json(res, 200, { ok: true, restartRequired: true, restartToken: markConsoleRestartPending("Discord sign in was disabled", session) });
}

async function discordOAuthEnableRoute(req, res) {
  const session = auth.requireAuth(req, res);
  if (!session) return;
  const auditUrl = sanitizedUrl(req, "/api/settings/discord-oauth/enable");
  const ACTION = "settings.discord-oauth-enabled";
  const actor = { tier: session.tier || "owner", userId: session.userId || "local-owner" };
  // Checks the in-process flag too, not just the (boot-time-stale)
  // persisted config: a disable in THIS process life is real and in effect
  // immediately (discordOAuthSoftDisabledInProcess), but config.discordOAuthDisabled
  // won't reflect it until an actual restart re-reads .env -- without this,
  // enable would wrongly refuse to reverse a disable that hasn't restarted yet.
  if (!config.discordOAuthDisabled && !discordOAuthSoftDisabledInProcess) {
    audit(config, auditUrl, ACTION, { ok: false, ...actor, reason: "not_disabled" });
    return json(res, 400, { error: "Discord sign-in is not currently disabled." });
  }
  // Checked separately from, and
  // before, the flags above -- Forget also sets discordOAuthSoftDisabledInProcess,
  // so without this an Enable call made during Forget's own restart window
  // would silently reverse the wipe with zero credential proof, using
  // config.discordOAuthClientSecret still cached at boot and unaffected by
  // the secret file Forget just deleted. A real Forget can only be undone by
  // setting Discord OAuth up again after the restart actually completes.
  if (discordOAuthForgottenInProcess) {
    audit(config, auditUrl, ACTION, { ok: false, ...actor, reason: "forgotten" });
    return json(res, 400, { error: "This Discord sign-in configuration was forgotten and must be set up again -- it cannot simply be re-enabled." });
  }
  // No fresh proof required: re-enabling only restores an
  // existing login option, it can never strand the acting session the way
  // disable/forget can, so the self-lockout rationale above does not apply.
  // Also clears the in-process override immediately, in case a disable is
  // still pending its own restart when the owner changes their mind.
  discordOAuthSoftDisabledInProcess = false;
  endSessionsForSecurityChange(auditUrl, "discord_sign_in_enabled", session, res);
  await updateEnvFileValue("DISCORD_OAUTH_DISABLED", "0");
  audit(config, auditUrl, ACTION, { ok: true, ...actor });
  return json(res, 200, { ok: true, restartRequired: true, restartToken: markConsoleRestartPending("Discord sign in was enabled", session) });
}

async function discordOAuthForgetRoute(req, res) {
  const session = auth.requireAuth(req, res);
  if (!session) return;
  const auditUrl = sanitizedUrl(req, "/api/settings/discord-oauth/forget");
  const ACTION = "settings.discord-oauth-forgotten";
  const actor = { tier: session.tier || "owner", userId: session.userId || "local-owner" };
  const deny = (status, payload, detail, headers) => {
    audit(config, auditUrl, ACTION, { ok: false, ...actor, ...detail });
    return json(res, status, payload, headers || {});
  };
  if (!config.discordOAuthAppConfigured && !config.discordOAuthDisabled) {
    return deny(400, { error: "Discord sign-in is not currently configured, so there is nothing to forget." }, { reason: "not_configured" });
  }
  // Same env-managed refusal as saveOAuthClientSecret above: Forget would
  // otherwise delete only the FILE,
  // leaving an inline DISCORD_OAUTH_CLIENT_SECRET fully active and Discord
  // sign-in still genuinely configured -- the opposite of what "Forget this
  // configuration entirely" promises. All-or-nothing, matching
  // adminPasswordEnvManaged's own precedent: this route does not do a
  // partial forget, since a partial success here is exactly the kind of
  // silent half-state this whole fix exists to close.
  if (config.discordOAuthClientSecretEnvManaged) {
    return deny(400, { error: "The Discord Client Secret is managed by DISCORD_OAUTH_CLIENT_SECRET, which this console cannot clear from Settings. Remove it from the environment (and restart) before using Forget." }, { reason: "secret_env_managed" });
  }
  const body = await readJson(req);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return deny(400, { error: "Request body must be a JSON object." }, { reason: "malformed_body" });
  }
  // At least as strict as disable -- this is strictly MORE
  // destructive (irreversible for the role/guild mapping, see the pre-wipe record below),
  // so it gets the identical self-lockout proof, never a lighter one.
  const proof = await requireFreshTier3Proof(req, res, body, {
    auditUrl, action: ACTION, actor, requireEnrolled: false,
  });
  if (!proof.ok) return;
  // Same immediate cutoff as disable, and for the same reason -- forget is
  // strictly more destructive, so it gets the identical guarantee. Also
  // marks this process as having genuinely forgotten its config (not just
  // paused), so Enable cannot silently reverse it -- see
  // discordOAuthForgottenInProcess's own comment.
  discordOAuthSoftDisabledInProcess = true;
  discordOAuthForgottenInProcess = true;
  auth.invalidateDiscordSessions();
  sessionRevalidator.forgetAll();
  endSessionsForSecurityChange(auditUrl, "discord_sign_in_forgotten", session, res);
  // Log the pre-wipe NON-secret fields (never the secret itself)
  // so a mistaken "Forget" has a recoverable record -- the secret is the only
  // piece an operator can always regenerate from Discord's own portal; the
  // guild ID and role mapping are hand-entered decisions with no external
  // system to re-derive them from.
  const preWipe = readSetupConfigValues();
  const recoverable = {
    guildId: preWipe.DISCORD_HOME_GUILD_ID || "",
    adminRoleIds: preWipe.DISCORD_CONSOLE_ADMIN_ROLE_IDS || "",
    moderatorRoleIds: preWipe.DISCORD_CONSOLE_MODERATOR_ROLE_IDS || "",
    playerRoleIds: preWipe.DISCORD_CONSOLE_PLAYER_ROLE_IDS || "",
    requireMfaTiers: preWipe.DISCORD_OAUTH_REQUIRE_MFA_TIERS || "",
  };
  const clearedFields = Object.fromEntries(DISCORD_OAUTH_ENV_FIELDS.map((key) => [key, ""]));
  clearedFields.DISCORD_OAUTH_DISABLED = "0"; // full forget returns to "never configured," not "configured but disabled"
  await updateEnvFileValues(clearedFields);
  // The Client Secret is NOT an .env key -- it is a
  // separate file (see discordOAuthSecretFile above). Clearing only the
  // fields above would leave the
  // one genuinely sensitive artifact on disk after the operator believes
  // it's gone. Deleted outright, not blanked, since there is no .env key
  // referencing it to blank.
  // ENOENT only: a bare catch would swallow EVERY error, including a real
  // permission or filesystem failure, as "already absent" -- reporting 200
  // while the secret file was still genuinely sitting on disk.
  try {
    unlinkSync(discordOAuthSecretFile());
  } catch (error) {
    if (error.code !== "ENOENT") {
      // By this point .env is ALREADY wiped and both in-process forgotten
      // flags are already set -- this is not a clean "nothing happened"
      // failure, it's a half-destroyed config. The `recoverable` pre-wipe
      // values (guildId, role mappings) are the point of the recoverability
      // guarantee, so they go in THIS audit entry: it is the one record that
      // guarantee exists to produce, needed most exactly here. The error text
      // says what is actually true: the rest of the configuration was already
      // cleared and the old values can be recovered from the audit log.
      return deny(500, { error: "Failed to delete the stored Discord Client Secret file. The rest of the Discord OAuth configuration was already cleared -- check the console's filesystem permissions, then use Settings -> Discord OAuth to re-enter the guild and role mapping from the audit log if needed." }, { reason: "secret_file_delete_failed", recoverable });
    }
  }
  audit(config, auditUrl, ACTION, { ok: true, ...actor, recoverable });
  return json(res, 200, { ok: true, restartRequired: true, restartToken: markConsoleRestartPending("The Discord connection was removed", session) });
}

async function apiKeyCreateRoute(req, res) {
  const body = await readJson(req);
  const created = await apiKeys.create({
    name: body.name,
    scopes: body.scopes,
    expiresAt: body.expiresAt,
    rateLimitPerMinute: body.rateLimitPerMinute
  });
  audit(config, req, "settings.api-key-create", { id: created.key.id, name: created.key.name, scopes: created.key.scopes });
  // `secret` is the only time the full key leaves the server. It is not
  // stored -- only its hash is -- so this response cannot be reproduced.
  return json(res, 200, { key: created.key, secret: created.secret });
}

async function apiKeyItemRoute(req, res, path) {
  // decodeURIComponent throws URIError on a malformed escape (%ZZ), which
  // surfaced as a 500 from an authenticated admin route rather than the 404
  // this path already intends for an unknown id.
  let id;
  try {
    id = decodeURIComponent(path.slice("/api/settings/api-keys/".length));
  } catch {
    return json(res, 404, { error: "That API key no longer exists." });
  }
  if (!id || id.includes("/")) return json(res, 404, { error: "That API key no longer exists." });

  if (req.method === "PUT") {
    const body = await readJson(req);
    const patch = {};
    for (const field of ["name", "scopes", "enabled", "expiresAt", "rateLimitPerMinute", "clearLastDenied"]) {
      if (body[field] !== undefined) patch[field] = body[field];
    }
    // Read first so the row shows what the edit changed, not only the result.
    const previous = apiKeys.get(id);
    const updated = await apiKeys.update(id, patch);
    if (!updated) return json(res, 404, { error: "That API key no longer exists." });
    audit(config, req, "settings.api-key-update", {
      id: updated.id,
      name: updated.name,
      scopes: updated.scopes,
      enabled: updated.enabled,
      previousScopes: previous?.scopes ?? null,
      previousEnabled: previous?.enabled ?? null,
      ...(patch.clearLastDenied === true ? { clearedLastDenied: previous?.lastDeniedAction ?? null } : {})
    });
    return json(res, 200, { key: updated });
  }

  if (req.method === "DELETE") {
    const revoked = await apiKeys.revoke(id);
    if (!revoked) return json(res, 404, { error: "That API key no longer exists." });
    audit(config, req, "settings.api-key-revoke", { id: revoked.id, name: revoked.name });
    return json(res, 200, { ok: true });
  }

  // No 405 branch: only PUT and DELETE resolve to an action for this prefix
  // (actions.js), so every other method returns null from actionForRoute and is
  // refused with 403 by the gate before reaching here. A 405 would be dead code
  // documenting a contract the dispatcher does not actually implement.
  return json(res, 404, { error: "That API key no longer exists." });
}

async function webPortRoute(req, res) {
  const body = await readJson(req);
  const port = validateWebPort(body.port);
  if (port !== config.port) await assertWebPortAvailable(port);
  const host = webConsoleDisplayHost(req);
  // A managed tunnel keeps its own address; its local relay follows the new
  // listener on startup. Never send that browser to a public hostname:LAN-port.
  const managedHttps = req.headers["x-dune-console-proxy"] === "1";
  const url = managedHttps ? `https://${host}` : `http://${host}:${port}`;
  await updateEnvFileValue("ADMIN_BIND_PORT", String(port));
  process.env.ADMIN_BIND_PORT = String(port);
  audit(config, req, "settings.change-web-port", { port });
  json(res, 200, {
    ok: true,
    port,
    url,
    message: `Web Console port saved. The console is restarting now, and this page may disconnect. Open ${url} in about 10 seconds.`
  });
  if (port !== config.port) scheduleConsoleRestart(port);
}

function validateWebPort(value) {
  const text = String(value || "").trim();
  if (!/^\d+$/.test(text)) {
    const error = new Error("Web Console port must be a number between 1 and 65535.");
    error.statusCode = 400;
    throw error;
  }
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    const error = new Error("Web Console port must be a number between 1 and 65535.");
    error.statusCode = 400;
    throw error;
  }
  return port;
}

function webConsoleDisplayHost(req) {
  const hostHeader = String(req.headers.host || "").trim();
  const host = hostHeader.replace(/^\[/, "").replace(/\](:\d+)?$/, "").replace(/:\d+$/, "");
  if (host && host !== "0.0.0.0") return host;
  return config.host === "0.0.0.0" ? "127.0.0.1" : config.host;
}

// One rebuild helper at a time. Returns "scheduled", "in-flight" (a helper was already
// asked for and has not failed or timed out) or "unavailable" (the host setup the helper
// needs is missing, so nothing was started). "scheduled" only means a helper will be asked
// for in a moment: onStarted runs once it has started (in mock mode, at once), which is when
// a one-time restart token is spent. A helper that fails to start frees the guard and never
// calls onStarted, so the same token can ask again.
const CONSOLE_RESTART_INFLIGHT_MS = 10 * 60 * 1000;
let consoleRestartInFlightUntil = 0;
function scheduleConsoleRestart(port, { onStarted } = {}) {
  if (Date.now() < consoleRestartInFlightUntil) return "in-flight";
  const composeProjectName = process.env.DUNE_COMPOSE_PROJECT_NAME || process.env.COMPOSE_PROJECT_NAME;
  // Mock mode (tests, demos) has no Docker to restart through: it takes the guard but starts nothing.
  if (!composeProjectName && !config.mockMode) {
    console.error("Cannot restart the Console because the main Dune Compose project name is missing.");
    return "unavailable";
  }
  consoleRestartInFlightUntil = Date.now() + CONSOLE_RESTART_INFLIGHT_MS;
  if (config.mockMode) {
    onStarted?.();
    return "scheduled";
  }
  setTimeout(() => {
    const helperName = `redblink-dune-console-restart-${Date.now()}`;
    const hostRepoRoot = process.env.DUNE_HOST_REPO_ROOT || config.repoRoot;
    const hostUid = process.env.DUNE_HOST_UID || String(process.getuid?.() ?? 0);
    const hostGid = process.env.DUNE_HOST_GID || String(process.getgid?.() ?? 0);
    const dockerSocketGid = process.env.DOCKER_SOCKET_GID || detectDockerSocketGid();
    const script = [
      "set -eu",
      "mkdir -p runtime/generated",
      "export DOCKER_SOCKET_GID=\"${DOCKER_SOCKET_GID:-$(stat -c '%g' /var/run/docker.sock 2>/dev/null || echo 0)}\"",
      `echo "[$(date -Is)] Restarting Dune Docker Console on port ${port}" >> runtime/generated/console-restart.log`,
      "docker compose -f docker-compose.web.yml build redblink-dune-docker-console >> runtime/generated/console-restart.log 2>&1",
      "docker rm -f redblink-dune-docker-console >> runtime/generated/console-restart.log 2>&1 || true",
      "docker compose -f docker-compose.web.yml up -d --no-deps redblink-dune-docker-console >> runtime/generated/console-restart.log 2>&1",
      "if [ -x runtime/scripts/tls-front.sh ]; then runtime/scripts/tls-front.sh reconcile >> runtime/generated/console-restart.log 2>&1; fi",
      `echo "[$(date -Is)] Dune Docker Console restart command finished" >> runtime/generated/console-restart.log`
    ].join("\n");
    const child = spawn("docker", buildSelfUpdateHelperDockerArgs({
      helperName,
      hostRepoRoot,
      composeProjectName,
      helperImage: "redblink-dune-docker-console:dev",
      hostUid,
      hostGid,
      dockerSocketGid,
      extraEnv: [`ADMIN_BIND_PORT=${port}`, `CONSOLE_TOTP_ENABLED=${config.consoleTotpEnabled ? "1" : "0"}`, ...hostedBotSecretEnv()],
      command: script
    }), {
      cwd: config.repoRoot,
      detached: true,
      stdio: "ignore",
      env: process.env
    });
    // A helper that could not even be started (docker missing, bad arguments) frees the
    // guard so the operator can try again, and leaves the restart token unspent. `docker run -d`
    // exits 0 once the helper container is running: that is when the token is spent.
    const startFailed = () => { consoleRestartInFlightUntil = 0; };
    child.once("error", startFailed);
    child.once("exit", (code) => { if (code === 0) onStarted?.(); else startFailed(); });
    child.unref();
  }, 750);
  return "scheduled";
}

// Says what happened when a route that has already authorized a restart tried to start it.
function consoleRestartReply(res, outcome) {
  if (outcome === "unavailable") {
    return json(res, 409, { error: "This installation cannot restart the Console from the browser (its Compose project name is not set). Restart it on the host with: dune console restart" });
  }
  return json(res, 202, {
    ok: true,
    instanceId: consoleInstanceId,
    message: outcome === "in-flight"
      ? "A Console restart is already in progress. This page will reconnect when the new Console is ready."
      : "Rebuilding the Console. This page will reconnect when the new Console is ready."
  });
}

// Starts the restart for a session route that has already authorized it.
function consoleRestartResponse(res) {
  return consoleRestartReply(res, scheduleConsoleRestart(config.port));
}

function assertWebPortAvailable(port) {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", (error) => {
      const message = error.code === "EADDRINUSE"
        ? `Port ${port} is already in use. Choose another Web Console port.`
        : `Port ${port} cannot be used: ${error.message}`;
      const responseError = new Error(message);
      responseError.statusCode = 400;
      reject(responseError);
    });
    server.once("listening", () => {
      server.close(() => resolve());
    });
    server.listen(port, config.host);
  });
}

function validateAdminPassword(value) {
  const password = String(value || "");
  const requirements = [
    password.length >= 13,
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /\d/.test(password),
    /[^A-Za-z0-9]/.test(password)
  ];
  if (requirements.some((passed) => !passed)) {
    const error = new Error("New password must be at least 13 characters and include lowercase letters, uppercase letters, numbers, and special symbols.");
    error.statusCode = 400;
    throw error;
  }
  if (password.length > 256 || /[\r\n\0]/.test(password)) {
    const error = new Error("New password contains unsupported characters.");
    error.statusCode = 400;
    throw error;
  }
  return password;
}

function updateEnvFileValue(key, value) {
  return updateEnvValue(config.repoRoot, key, value);
}

// Every caller writing more than one related key must use this, not a loop of
// updateEnvFileValue calls -- a loop still races against a different request's
// write landing between iterations, even though each individual call is
// itself serialized (see envFile.js's own header comment).
function updateEnvFileValues(fields) {
  return updateEnvValues(config.repoRoot, fields);
}

async function dbJson(res, fn, headers) {
  try {
    return json(res, 200, await fn(), headers);
  } catch (error) {
    const payload = apiErrorPayload(error, error.unsupported ? 501 : 500);
    return json(res, payload.status, { supported: false, ...payload.body }, headers);
  }
}

async function serverActivityRoute(req, res, url) {
  const headers = { "cache-control": "private, no-store" };
  if (!serverActivityAccess(req.authSession) || req.authApiKey) {
    return json(res, 403, { error: "Your account does not have permission to access this resource." }, headers);
  }
  if (req.method === "POST") {
    if (!applyMutationRateLimit(req, res, "admin.activity.configure")) return;
    const value = validWalletAlert((await readJson(req))?.threshold);
    if (value === null) return json(res, 400, { error: "Enter a whole number from 0 to 1,000,000,000,000." }, headers);
    return dbJson(res, async () => {
      const result = config.mockMode ? { threshold: value } : await saveWalletAlert(db, value);
      audit(config, req, "admin.activity.configure", { walletAlertThreshold: value });
      return result;
    }, headers);
  }
  const view = url.searchParams.get("view") ?? "transfers";
  const account = activityAccount(url.searchParams.get("account") ?? "0");
  const rawBefore = url.searchParams.get("before");
  const before = rawBefore === null ? null : activityAccount(rawBefore);
  const search = (url.searchParams.get("q") || "").trim().slice(0, 80);
  if (account === null || (rawBefore !== null && (!before || before === "0"))) {
    return json(res, 400, { error: "Invalid Server Activity filter." }, headers);
  }
  const canConfigure = evaluate(req.authSession, "admin:activity:configure");
  if (view === "economy") return dbJson(res, async () => {
    const exchangeBlacklist = evaluate(req.authSession, "exchange:read") ? readExchangeConfig(config.repoRoot).blacklistedOwnerIds : null;
    const data = config.mockMode ? { samples: [], alerts: [], players: [], threshold: "1000000" }
      : await activityEconomyView(db, account, search, { exchangeBlacklist });
    return { ...data, canConfigure };
  }, headers);
  if (view === "sessions") return dbJson(res, () => config.mockMode
    ? { days: [], sessions: [], players: [], progression: [] } : activitySessionView(db, account, search), headers);
  if (view === "receipt") {
    const id = activityAccount(url.searchParams.get("id"));
    const offset = Number(url.searchParams.get("offset") ?? "0");
    if (!id || id === "0" || !Number.isInteger(offset) || offset < 0 || offset >= 500) {
      return json(res, 400, { error: "Invalid Server Activity filter." }, headers);
    }
    return dbJson(res, async () => {
      const receipt = config.mockMode ? null : await activityTransferReceipt(db, id, offset);
      if (!receipt) throw Object.assign(new Error("Transfer receipt not found."), { statusCode: 404 });
      return receipt;
    }, headers);
  }
  if (view === "cheat-flags") {
    const filters = cheatFlagFilters(url.searchParams.get("type"), url.searchParams.get("severity"));
    if (!filters) return json(res, 400, { error: "Invalid Server Activity filter." }, headers);
    return dbJson(res, () => config.mockMode
      ? { supported: false, flags: [], types: [], total: 0, next: null, players: [] }
      : activityCheatFlagsView(db, account, search, filters, before), headers);
  }
  if (view === "characters") return dbJson(res, async () => ({ players: config.mockMode ? [] : await searchActivityPlayers(db, search) }), headers);
  if (view === "transfers") return dbJson(res, () => config.mockMode
    ? { entries: [], next: null, ledger: [], gameCounts: [] } : activityTransfersView(db, before), headers);
  return json(res, 400, { error: "Invalid Server Activity view." }, headers);
}

function apiErrorPayload(error, fallbackStatus = 500) {
  const rawMessage = String(error?.message || "Unexpected error.");
  if (isPostgresUnavailableError(error, rawMessage)) {
    return {
      status: 503,
      body: { error: POSTGRES_UNAVAILABLE_MESSAGE, reason: POSTGRES_UNAVAILABLE_MESSAGE, [PUBLIC_ERROR]: true }
    };
  }
  const message = redact(friendlyJsonError(rawMessage));
  return {
    status: error?.statusCode || fallbackStatus,
    body: { error: message, reason: message, ...(isBackendError(error) ? { [BACKEND_ERROR]: true } : publicMark(error)) }
  };
}

function isPostgresUnavailableError(error, rawMessage = "") {
  // Note: error?.code === "ECONNREFUSED" and the generic "connect
  // ECONNREFUSED" regex below already catch every real case regardless
  // of which port Postgres is configured on -- this specific-port regex
  // is effectively redundant, but is kept (now port-aware instead of
  // hardcoded to the stock port 15432) for clearer log/error matching on
  // deployments with a non-default configured Postgres port. Pass
  // config.repoRoot explicitly rather than relying on resolvePorts()'s
  // process.cwd() default coincidentally matching it -- postgres itself
  // is env-var-only so this doesn't change behavior today, but avoids
  // depending on that coincidence for any future profile-backed field.
  const postgresPort = resolvePorts(process.env, config.repoRoot).postgres;
  return error?.code === "ECONNREFUSED"
    || new RegExp(`ECONNREFUSED.*127\\.0\\.0\\.1:${postgresPort}`, "i").test(rawMessage)
    || /connect\s+ECONNREFUSED/i.test(rawMessage);
}

function friendlyJsonError(rawMessage) {
  if (/Unexpected token|Unexpected end of JSON|is not valid JSON|invalid json/i.test(rawMessage)) {
    return "The console found invalid saved data for this page. Refresh the page and try again.";
  }
  return rawMessage || "Request failed.";
}

async function exportJson(res, filename, fn) {
  try {
    const data = await fn();
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`
    });
    // host-view: scrubbed
    res.end(JSON.stringify(bodyForHostView(res.req?.authSession, data), null, 2));
  } catch (error) {
    const status = error.unsupported ? 501 : 500;
    json(res, status, { supported: false, error: redact(error?.message || "Unexpected error."), reason: redact(error?.message || "Unexpected error."), ...publicMark(error) });
  }
}

function parseDatabaseFilterParam(url) {
  const raw = url.searchParams.get("filter");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Invalid filter parameter");
  }
}

function databaseTableRoute(req, res, path, action, url) {
  const parts = path.split("/");
  const schema = decodeURIComponent(parts[4]);
  const table = decodeURIComponent(parts[5]);
  if (action === "columns") return dbJson(res, () => duneDb.tableColumns(db, schema, table));
  if (action === "count") return dbJson(res, () => duneDb.tableCount(db, schema, table, parseDatabaseFilterParam(url)));
  return dbJson(res, () => duneDb.tablePreview(db, schema, table, url.searchParams.get("limit") || 50, url.searchParams.get("offset") || 0, parseDatabaseFilterParam(url)));
}

// playerProfileRoute below scopes a `player`-tier session to their own player
// id, and every by-id *sub-resource* GET route (inventory, vehicles, bases,
// currency, position, vitals, etc.) dispatched through
// dbPlayerRoute/dbPlayerUnsupported must be scoped the same way: otherwise any
// authenticated player-tier caller could read any other player's live GPS
// position, inventory, currency, and more just by walking sequential ids.
// playerProfileRoute goes through the same check, so the two scoping checks
// can't drift apart.
async function requireOwnPlayerAccess(req, res, playerId, refusal = "You can only view your own player data.") {
  const session = req.authSession;
  if (session.tier !== "player") return true;
  const linked = await duneDb.getLinkedPlayer(db, session.userId);
  if (!linked) {
    json(res, 200, { notLinked: true, reason: PLAYER_LINK_INSTRUCTIONS.reason, linkInstructions: PLAYER_LINK_INSTRUCTIONS });
    return false;
  }
  if (!isOwnCharacterId(linked, playerId)) {
    json(res, 403, { error: refusal });
    return false;
  }
  return true;
}

// Options for a database read that reports a caught error inside its result.
function resultErrorText(session) {
  return { errorText: (error) => errorTextForViewer(session, error, error.message) };
}

async function dbPlayerRoute(req, res, path, fn) {
  const id = decodeURIComponent(path.split("/")[3]);
  if (!(await requireOwnPlayerAccess(req, res, id))) return;
  return dbJson(res, async () => {
    await duneDb.resolvePlayerTargetCached(db, id);
    return fn(db, id);
  });
}

async function dbPlayerUnsupported(req, res, path, feature) {
  const id = decodeURIComponent(path.split("/")[3]);
  if (!(await requireOwnPlayerAccess(req, res, id))) return;
  return dbJson(res, async () => {
    await duneDb.resolvePlayerTargetCached(db, id);
    return duneDb.unsupportedPlayerFeature(db, id, feature);
  });
}

// Starts a task for a request and records which action authorized it.
function startTask(req, type, operation, payload, options = {}) {
  return tasks.create(type, operation, payload, { ...options, requiredAction: req.authAction });
}

// The owner reads every task. Other tiers read the tasks started by an action
// their own policy permits, so a task with no recorded action is owner-only.
function mayReadTask(req, entry) {
  return req.authSession?.tier === "owner" || Boolean(entry.requiredAction && principalMay(req, entry.requiredAction));
}

async function task(req, res, type, operation, payload, options = {}) {
  try {
    buildDuneArgs(operation, payload);
  } catch (error) {
    return json(res, 400, { error: redact(error?.message || "Unexpected error.") });
  }
  if (await maybeQueueRestart(req, res, type, operation, payload)) return;
  if (type === "storage" && dockerCleanupSchedule.isRunning()) {
    return json(res, 409, { error: "Automatic Docker cleanup is already running." });
  }
  // A server task changes what status/readiness report; don't serve the old answer.
  if (type === "server") statusReads.invalidate();
  // Only `payload` is audited. Secrets travel in options.env, which is never
  // written to the audit log nor stored on the task -- keep it that way.
  audit(config, req, `task.${operation}`, payload);
  return json(res, 202, { task: startTask(req, type, operation, payload, options) });
}

// Restart Queue gate. When the queue is enabled and real players are online, a
// console-triggered restart becomes a countdown instead of running immediately.
// Returns true when it has already sent the HTTP response (queued or rejected),
// false to let the caller restart as normal. An explicit `?restartQueue=immediate`
// override, a disabled queue, an empty battlegroup, or an undeterminable online
// count all fall through to an immediate restart. The countdown processor
// dispatches via tasks.create() directly, so it never re-enters this gate.
async function maybeQueueRestart(req, res, type, operation, payload) {
  const classification = restartQueue.classifyRestart(operation, payload);
  if (!classification) return false;
  let settings;
  try {
    settings = restartQueue.readSettings(config);
  } catch {
    return false;
  }
  if (!settings.enabled) return false;
  if (restartQueueImmediateRequested(req)) {
    audit(config, req, "restart-queue.override-immediate", { operation, target: classification.target });
    return false;
  }
  let online = 0;
  let battlegroupOnline = null;
  try {
    const scoped = await scopedOnlineCount(classification);
    online = scoped.online;
    battlegroupOnline = scoped.battlegroupOnline;
  } catch {
    // If we cannot read the online count the database is usually down or
    // restarting -- there are no players to protect, so let the restart proceed.
    return false;
  }
  if (online <= 0) return false;

  const decision = restartQueue.canQueue(restartQueue.readState(config).entries, classification.target, classification.mapKey);
  if (!decision.ok) {
    json(res, 409, { queued: false, error: decision.reason, state: restartQueue.publicState(config) });
    return true;
  }
  const entry = restartQueue.appendEntry(config, {
    target: classification.target,
    type,
    operation,
    payload,
    mapKey: classification.mapKey,
    mapLabel: classification.mapLabel,
    partitionId: classification.partitionId,
    map: classification.map,
    requestedBy: "web-admin",
    countdownMinutes: settings.defaultCountdownMinutes,
    now: Date.now()
  });
  audit(config, req, "restart-queue.enqueue", { operation, target: classification.target, mapLabel: classification.mapLabel, entryId: entry.id, online, battlegroupOnline });
  recordAdminHistory(config, {
    command: "web-restart-queue",
    target: classification.target === "battlegroup" ? "battlegroup" : classification.mapLabel,
    friendly: "Restart Queue",
    path: "runtime/generated/restart-queue-state.json",
    result: "queued",
    message: classification.target !== "battlegroup" && battlegroupOnline !== null && battlegroupOnline !== online
      ? `${settings.defaultCountdownMinutes}-minute countdown (${online} online on this map, ${battlegroupOnline} in the battlegroup)`
      : `${settings.defaultCountdownMinutes}-minute countdown (${online} online)`
  });
  json(res, 202, { queued: true, online, battlegroupOnline, entryId: entry.id, state: restartQueue.publicState(config) });
  return true;
}

// Online count for a restart decision, scoped to the actual target: a
// battlegroup restart affects everyone, but a map/sietch restart only affects
// players on that partition, so it must not be gated (or auto-run) by who
// happens to be online elsewhere. Always also returns the battlegroup-wide
// figure so callers can surface both ("2 online on this map, 5 in the
// battlegroup") -- for a battlegroup classification the two are the same
// query. Falls back to the battlegroup count when the target's map/partition
// can't be resolved, so an unresolvable target never silently reports 0.
async function scopedOnlineCount(classification) {
  const battlegroup = await duneDb.countOnlinePlayers(db);
  const battlegroupOnline = battlegroup.supported ? battlegroup.online : null;
  if (classification.target === "battlegroup") {
    return { online: battlegroupOnline ?? 0, battlegroupOnline };
  }
  const scoped = await duneDb.countOnlinePlayersForTarget(db, { partitionId: classification.partitionId, map: classification.map });
  return { online: scoped.supported ? scoped.online : (battlegroupOnline ?? 0), battlegroupOnline };
}

function restartQueueImmediateRequested(req) {
  try {
    const parsed = new URL(req.url, "http://localhost");
    const value = String(
      parsed.searchParams.get("restartQueue") || parsed.searchParams.get("queueMode") || parsed.searchParams.get("immediate") || ""
    ).toLowerCase();
    return value === "immediate" || value === "1" || value === "true";
  } catch {
    return false;
  }
}

// Dispatch an entry's underlying restart. Flips the write-ahead `restarting`
// marker and persists BEFORE dispatch so a mid-restart console bounce (a
// battlegroup restart takes the console container with it) never re-fires it on
// boot, then removes the entry so the section returns to idle.
async function executeRestartEntry(entry) {
  if (!entry) return;
  try {
    restartQueue.markEntryRestarting(config, entry.id);
    audit(config, null, "restart-queue.execute", { operation: entry.operation, target: entry.target, mapLabel: entry.mapLabel, entryId: entry.id });
    tasks.create(entry.type || "server", entry.operation, entry.payload || {});
    restartQueue.removeEntry(config, entry.id);
  } catch (error) {
    console.error(`Restart queue execution failed for ${entry.operation}: ${redact(error?.message || "Unexpected error.")}`);
  }
}

async function restartQueueAutoTick() {
  if (restartQueueAutoRunning) return;
  const now = Date.now();
  if (now - restartQueueAutoLastRun < 5000) return;
  let state;
  try {
    state = restartQueue.readState(config);
  } catch {
    return;
  }
  if (!state.entries.length) return;
  restartQueueAutoRunning = true;
  restartQueueAutoLastRun = now;
  try {
    const settings = restartQueue.readSettings(config);
    let battlegroupOnline = null;
    try {
      const count = await duneDb.countOnlinePlayers(db);
      battlegroupOnline = count.supported ? count.online : null;
    } catch {
      battlegroupOnline = null;
    }
    for (const entry of state.entries) {
      if (entry.status !== "counting") continue;
      // Battlegroup entries were already scoped to everyone by the query above.
      // A map entry must only look at players on that specific partition --
      // otherwise a map with nobody on it would keep counting down just
      // because players are online elsewhere in the battlegroup, and (worse)
      // a map WITH players would auto-execute the moment the battlegroup as a
      // whole happened to read zero.
      let online = battlegroupOnline;
      if (entry.target !== "battlegroup") {
        try {
          const scoped = await duneDb.countOnlinePlayersForTarget(db, { partitionId: entry.partitionId, map: entry.map });
          online = scoped.supported ? scoped.online : battlegroupOnline;
        } catch {
          online = battlegroupOnline;
        }
      }
      if (online === 0) {
        await executeRestartEntry(entry);
        continue;
      }
      for (const mark of restartQueue.checkpointsDue(entry, settings.broadcastCheckpoints, now)) {
        try {
          await restartQueue.sendWarning(config, entry, mark, settings);
          restartQueue.recordCheckpointSent(config, entry.id, mark);
        } catch (error) {
          // Leave the mark unrecorded so the next tick retries it. Infra errors
          // (RabbitMQ/container down) are expected transiently during a restart.
          const message = String(error?.message || "Unexpected error.");
          if (!/publish|rabbitmq|docker|container|ECONNREFUSED|ECONNRESET/i.test(message)) {
            console.error(`Restart queue warning failed: ${redact(message)}`);
          }
        }
      }
      if (Date.now() >= entry.restartAt) await executeRestartEntry(entry);
    }
  } finally {
    restartQueueAutoRunning = false;
  }
}

// One-time boot reconciliation of the persisted queue. See restartQueue.recover.
function recoverRestartQueue() {
  let state;
  try {
    state = restartQueue.readState(config);
  } catch {
    return;
  }
  if (!state.entries.length) return;
  const settings = restartQueue.readSettings(config);
  const result = restartQueue.recover(state, Date.now(), settings.recoveryGraceMinutes);
  restartQueue.writeState(config, result.keep);
  for (const entry of result.cleared) audit(config, null, "restart-queue.recovered-cleared", { entryId: entry.id, operation: entry.operation });
  for (const entry of result.discarded) audit(config, null, "restart-queue.recovered-discarded", { entryId: entry.id, operation: entry.operation });
  for (const entry of result.executeNow) void executeRestartEntry(entry);
  if (result.resume.length) console.log(`Restart queue resumed ${result.resume.length} countdown(s) after boot.`);
}

// `partitionId`/`map` scope `playersOnline` to a specific restart target (the
// interception dialog passes these before the admin has committed to a
// restart, so it can show "2 online on this map" instead of the battlegroup
// figure). `battlegroupPlayersOnline` is always the unscoped count -- for a
// battlegroup-wide request the two are identical -- so the UI can show both
// when they differ.
async function restartQueueStatusRoute(req, res, url) {
  const settings = restartQueue.readSettings(config);
  let online = null;
  let battlegroupOnline = null;
  let supported = true;
  try {
    const count = await duneDb.countOnlinePlayers(db);
    battlegroupOnline = count.supported ? count.online : null;
    supported = count.supported;
    online = battlegroupOnline;
  } catch {
    online = null;
    battlegroupOnline = null;
    supported = false;
  }
  const partitionId = Number(url?.searchParams?.get("partitionId") || 0);
  const map = String(url?.searchParams?.get("map") || "").trim();
  if (partitionId > 0 || map) {
    try {
      const scoped = await duneDb.countOnlinePlayersForTarget(db, { partitionId, map });
      if (scoped.supported) online = scoped.online;
    } catch {
      // Keep the battlegroup-wide fallback already assigned above.
    }
  }
  return json(res, 200, {
    settings,
    defaults: restartQueue.defaultSettings(),
    state: restartQueue.publicState(config),
    playersOnline: online,
    battlegroupPlayersOnline: battlegroupOnline,
    playersOnlineSupported: supported
  });
}

async function restartQueueSaveRoute(req, res) {
  const body = await readJson(req);
  try {
    const result = restartQueue.saveSettings(config, body);
    audit(config, req, "restart-queue.save", { enabled: result.settings.enabled, defaultCountdownMinutes: result.settings.defaultCountdownMinutes });
    recordAdminHistory(config, {
      command: "web-restart-queue",
      target: "server",
      friendly: "Restart Queue",
      path: "runtime/generated/restart-queue.json",
      result: "saved",
      message: result.settings.enabled ? "enabled" : "disabled"
    });
    return json(res, 200, { ok: true, ...result, state: restartQueue.publicState(config) });
  } catch (error) {
    return json(res, 400, { error: redact(error?.message || "Unexpected error.") });
  }
}

async function restartQueueCancelRoute(req, res) {
  const body = await readJson(req);
  const id = String(body.id || "").trim();
  if (!id) return json(res, 400, { error: "A queue entry id is required." });
  restartQueue.removeEntry(config, id);
  audit(config, req, "restart-queue.cancel", { entryId: id });
  return json(res, 200, { ok: true, state: restartQueue.publicState(config) });
}

async function restartQueueRestartNowRoute(req, res) {
  const body = await readJson(req);
  const id = String(body.id || "").trim();
  if (!id) return json(res, 400, { error: "A queue entry id is required." });
  const entry = restartQueue.readState(config).entries.find((candidate) => candidate.id === id);
  if (!entry) return json(res, 404, { error: "That restart is no longer queued." });
  audit(config, req, "restart-queue.restart-now", { entryId: id });
  await executeRestartEntry(entry);
  return json(res, 200, { ok: true, state: restartQueue.publicState(config) });
}

async function characterTransferSettingsRoute(req, res) {
  if (req.method === "GET") return json(res, 200, await readCharacterTransferSettingsStatus(config));
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
  const body = await readJson(req);
  try {
    const result = await saveAndApplyCharacterTransferSettings(config, body.settings || {}, { defaults: Boolean(body.restoreDefaults) });
    audit(config, req, "admin.character-transfer-settings.save", { restoreDefaults: Boolean(body.restoreDefaults), settings: result.settings });
    return json(res, 200, { ok: true, ...result });
  } catch (error) {
    return json(res, error.statusCode || 500, { error: redact(error?.message || "Unexpected error."), ...publicMark(error) });
  }
}

async function messageOfTheDayRoute(req, res) {
  if (req.method === "GET") return json(res, 200, readMessageOfTheDay(config));
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
  const body = await readJson(req);
  try {
    const result = body.restoreDefaults ? restoreMessageOfTheDay(config) : saveMessageOfTheDay(config, body.settings || body);
    let primedOnlinePlayers = 0;
    if (result.settings.enabled) {
      const players = await duneDb.listAllPlayers(db, { status: "online" }).catch(() => ({ rows: [] }));
      primedOnlinePlayers = primeMessageOfTheDayOnlineState(config, players.rows || []).delivered;
    }
    audit(config, req, "admin.message-of-the-day.save", { restoreDefaults: Boolean(body.restoreDefaults), enabled: result.settings.enabled, deliveryMode: result.settings.deliveryMode });
    recordAdminHistory(config, {
      command: "web-message-of-the-day",
      target: result.settings.deliveryMode,
      friendly: "Message of the Day",
      path: "runtime/generated/message-of-the-day.json",
      result: "saved",
      message: result.settings.enabled ? result.settings.message : "disabled"
    });
    return json(res, 200, {
      ok: true,
      ...result,
      status: readMessageOfTheDay(config).status,
      delivery: {
        primedOnlinePlayers,
        note: result.settings.enabled
          ? result.settings.deliveryMode === "daily"
            ? "Players who are online while this is saved will become eligible again after 24 hours."
            : result.settings.deliveryMode === "map"
              ? "Players who are online while this is saved will receive the message after their next map transfer or login."
            : "Players who are online while this is saved will receive the message after their next login."
          : "Message of the Day delivery is disabled."
      }
    });
  } catch (error) {
    audit(config, req, "admin.message-of-the-day.save", { supported: false, error: redact(error?.message || "Unexpected error.") });
    return json(res, error.statusCode || 400, { error: redact(error?.message || "Unexpected error.") });
  }
}

async function playerLoginMessagesRoute(req, res) {
  const headers = { "cache-control": "no-store" };
  try {
    if (req.method === "GET") return json(res, 200, { messages: playerLoginMessages.list() }, headers);
    if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" }, headers);
    const body = await readJson(req);
    let entries;
    if (body?.action === "queue") entries = await playerLoginMessages.queue({ playerIds: body.playerIds ?? [body.playerId], message: body.message });
    else if (body?.action === "cancel") entries = [playerLoginMessages.cancel(body.id)];
    else return json(res, 400, { error: "Choose whether to queue or cancel a player message." }, headers);
    audit(config, req, `admin.player-login-messages.${body.action}`, { ids: entries.map((entry) => entry.id) });
    const readAction = "admin:player-login-messages:read";
    const canReadQueue = evaluate(req.authSession, readAction) && (!req.authApiKey || apiKeys.allows(req.authApiKey, readAction));
    return json(res, 200, { messages: canReadQueue ? playerLoginMessages.list() : entries }, headers);
  } catch (error) {
    const payload = apiErrorPayload(error);
    return json(res, payload.status, payload.body, headers);
  }
}

// Read-only: the shipped refining data (see refiningRecipes.js); 404 when the Console has none. Only GET is served: ROUTE_ACTIONS
// has a row for GET alone, so the router refuses every other verb before it gets here.
// A file found wrong is judged once and the same error comes back until it changes, so it is logged once too. Failures that are
// not remembered (a read error, a missing catalog) make a new Error on every request, so the log line is deduplicated on its
// text, not on the Error object, and starts again after a request that worked.
let lastRefiningMessage = null;
function refiningRecipesRoute(res) {
  const headers = { "cache-control": "no-store" };
  try {
    const answer = loadRefiningRecipes(config.repoRoot);
    lastRefiningMessage = null;
    if (!answer) return json(res, 404, { error: "No refining data is installed on this Console." }, headers);
    return json(res, 200, answer, headers);
  } catch (error) {
    // The text can carry bytes of the file (a parse error quotes some): control characters are dropped, the length is capped.
    const message = redact(String(error?.message || "Unexpected error.")).replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").slice(0, 500);
    if (message !== lastRefiningMessage) {
      lastRefiningMessage = message;
      console.warn(`Refining data could not be served: ${message}`);
    }
    return json(res, 500, { error: "Refining data is unavailable." }, headers);
  }
}

async function playerAnnouncementsRoute(req, res) {
  if (req.method === "GET") return json(res, 200, readPlayerAnnouncements(config));
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
  const body = await readJson(req);
  try {
    const result = body.restoreDefaults ? restorePlayerAnnouncements(config) : savePlayerAnnouncements(config, body.settings || body);
    if (result.settings.joinEnabled || result.settings.leaveEnabled) {
      const players = await duneDb.listAllPlayers(db, { status: "online" }).catch(() => ({ rows: [] }));
      primePlayerAnnouncementOnlineState(config, players.rows || []);
    }
    audit(config, req, "admin.player-announcements.save", { restoreDefaults: Boolean(body.restoreDefaults), joinEnabled: result.settings.joinEnabled, leaveEnabled: result.settings.leaveEnabled });
    recordAdminHistory(config, {
      command: "web-player-announcements",
      target: "online-status",
      friendly: "Join Leave Announcements",
      path: "runtime/generated/player-announcements.json",
      result: "saved",
      message: result.settings.joinEnabled || result.settings.leaveEnabled ? "enabled" : "disabled"
    });
    return json(res, 200, { ok: true, ...result });
  } catch (error) {
    audit(config, req, "admin.player-announcements.save", { supported: false, error: redact(error?.message || "Unexpected error.") });
    return json(res, error.statusCode || 400, { error: redact(error?.message || "Unexpected error.") });
  }
}

async function landsraadRoute(req, res, action, url = null) {
  if (req.method === "GET" && action === "overview") return dbJson(res, () => duneDb.landsraadOverview(db));
  if (req.method === "GET" && action === "terms") return dbJson(res, () => duneDb.landsraadTerms(db, { limit: url?.searchParams.get("limit") || undefined }));
  if (req.method === "GET" && action === "decrees") return dbJson(res, () => duneDb.landsraadDecrees(db));
  if (req.method === "GET" && action === "milestone-preset") return json(res, 200, { preset: readLandsraadMilestonePreset(config) });
  if (req.method !== "POST") return json(res, 405, { error: "Method not allowed" });
  const body = await readJson(req);
  try {
    let result;
    if (action === "task-goal") result = await duneDb.updateLandsraadTaskGoal(db, body.taskId, body.goalAmount);
    else if (action === "term-task-goals") result = await duneDb.updateLandsraadTermTaskGoals(db, body.termId, body.goalAmount);
    else if (action === "milestone-preset") {
      saveLandsraadMilestonePreset(config, body);
      result = await applySavedLandsraadMilestonePreset(config, db);
    }
    else if (action === "reward-tier") result = await duneDb.updateLandsraadRewardTier(db, body);
    else if (action === "player-contribution") result = await duneDb.setLandsraadPlayerContribution(db, body);
    else return json(res, 404, { error: "Not found" });
    audit(config, req, `admin.landsraad.${action}`, { ...body, ok: true });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, `admin.landsraad.${action}`, { ...body, ok: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, error.unsupported ? 501 : 400);
    return json(res, payload.status, { supported: false, ...payload.body });
  }
}

async function confirmedTask(req, res, type, operation, payload, phrase) {
  const body = await readJson(req);
  if (phrase && body.confirmation !== phrase) {
    return json(res, 400, { error: `Confirmation phrase required: ${phrase}` });
  }
  return task(req, res, type, operation, { ...payload, ...body });
}

async function memoryRoute(req, res) {
  const body = await readJson(req);
  const operation = body.action === "unset" ? "memoryUnset" : "memorySet";
  const phrase = operation === "memoryUnset" ? "UNSET MAP MEMORY" : "SET MAP MEMORY";
  if (body.confirmation !== phrase) return json(res, 400, { error: `Confirmation phrase required: ${phrase}` });
  return task(req, res, "maps", operation, body);
}

async function memoryBalancerRoute(req, res) {
  const body = await readJson(req);
  const enabled = Boolean(body.enabled);
  if (enabled === memoryBalancer.publicState().enabled) return json(res, 200, memoryBalancer.publicState());

  const state = await memoryBalancer.setEnabled(enabled);
  audit(config, req, "maps.memory.balancer", { enabled });
  return json(res, 200, state);
}

async function memorySwapStatusRoute(res) {
  try {
    const result = await runDune(config, buildDuneArgs("memorySwapStatus"), { timeoutMs: 15000 });
    return json(res, 200, parseMemorySwapStatus(result.stdout));
  } catch (error) {
    return json(res, 500, { error: redact(error?.message || "Unexpected error.") });
  }
}

async function memorySwapRoute(req, res) {
  const body = await readJson(req);
  const enabled = body.enabled === true;
  const phrase = enabled ? "ENABLE MEMORY SWAP" : "DISABLE MEMORY SWAP";
  if (body.confirmation !== phrase) return json(res, 400, { error: `Confirmation phrase required: ${phrase}` });
  const operation = enabled ? "memorySwapEnable" : "memorySwapDisable";
  audit(config, req, "maps.memory.swap", { enabled, perServerGiB: body.perServerGiB, poolGiB: body.poolGiB, swappiness: body.swappiness });
  return task(req, res, "maps", operation, body);
}

// Read-only, aggregate-only PvP/PvE combat state for a map's partitions.
// Resolved from the effective UserGame.ini configuration via
// services/mapCombatState.js — never from database labels, dimension
// index, display names, or lifecycle mode. See docs on
// services/mapCombatState.js for the full contract.
async function mapCombatStateRoute(res, url) {
  const map = String(url.searchParams.get("map") || "").trim();
  if (!map) return json(res, 400, { error: "map query parameter is required." });
  return dbJson(res, async () => {
    const partitionResult = await duneDb.mapCombatPartitionRows(db, map);
    if (partitionResult.capabilities?.combatState === false) {
      return { map, mapState: "UNKNOWN", partitions: [], reason: partitionResult.reason };
    }
    const partitionRows = partitionResult.rows.map((row) => ({
      partitionId: row.partition_id,
      dimensionIndex: row.dimension_index,
      databaseLabel: row.database_label || null,
      serverId: row.server_id || "",
      ready: Boolean(row.ready),
      alive: Boolean(row.alive),
      blocked: Boolean(row.blocked)
    }));
    return resolveMapCombatState(config, map, partitionRows, resultErrorText(res.req?.authSession));
  });
}

async function mapSettingsRoute(req, res) {
  const body = await readJson(req);
  if (body.confirmation !== "SAVE MAP SETTINGS") return json(res, 400, { error: "Confirmation phrase required: SAVE MAP SETTINGS" });
  const map = String(body.map || "");
  const partitionId = String(body.partitionId || "").trim();
  const memoryChanged = Boolean(body.memoryChanged);
  const modeChanged = Boolean(body.modeChanged);
  const idleChanged = Object.hasOwn(body, "idleSeconds");
  if (!map) return json(res, 400, { error: "Map is required." });
  if (memoryChanged && partitionId && map.trim().toLowerCase() === "polarcap_1") {
    return json(res, 400, { error: "Set Memory per World on Polar Sink to update all its worlds." });
  }
  if (idleChanged && (partitionId || !validMapIdleDelay(body.idleSeconds))) {
    return json(res, 400, { error: "Set the map's idle unload delay to 30–3,600 seconds, or use the server default." });
  }
  if (!memoryChanged && !modeChanged && !idleChanged) return json(res, 400, { error: "No map setting changes were submitted." });
  const restart = false;
  const payload = {
    map,
    partitionId,
    mode: String(body.mode || ""),
    memory: String(body.memory || ""),
    modeChanged,
    memoryChanged,
    ...(idleChanged ? { idleSeconds: body.idleSeconds } : {}),
    ...(restart ? restartPayload("map", map, partitionId) : { restartMode: "none", restartLabel: map })
  };
  audit(config, req, "maps.settings.save", { map, partitionId, modeChanged, memoryChanged, idleChanged, restartMode: payload.restartMode });
  return json(res, 202, { task: startTask(req, "maps", "mapsApplySettings", payload) });
}

async function userSettingsSchemaRoute(res) {
  try {
    const result = await runDune(config, buildDuneArgs("userSettingsMetadata"), { timeoutMs: 8000 });
    return json(res, 200, JSON.parse(result.stdout || "{}"));
  } catch (error) {
    return json(res, 500, { error: redact(error?.message || "Unexpected error.") });
  }
}

function settingsOutput(req, text) {
  return principalMay(req, "maps:write-config") ? text || "" : maskSettingsSecrets(text);
}

async function userSettingsRawRoute(req, res, url) {
  const kind = String(url.searchParams.get("kind") || "engine");
  const map = (kind === "client-game" || kind === "client-engine") ? (url.searchParams.get("map") || "") : (url.searchParams.get("map") || "Survival_1");
  const partitionId = url.searchParams.get("partitionId") || "";
  const operation = kind === "profile"
    ? "userSettingsProfileRaw"
    : kind === "client-game"
      ? "userSettingsClientGameIni"
      : kind === "client-engine"
        ? "userSettingsClientEngineIni"
        : kind === "engine"
          ? "userSettingsRawEngine"
          : "userSettingsRawGame";
  try {
    const result = await runDune(config, buildDuneArgs(operation, { map, partitionId }), { timeoutMs: 8000, redactOutput: false });
    return json(res, 200, { content: settingsOutput(req, result.stdout) });
  } catch (error) {
    return json(res, 500, { error: redact(error?.message || "Unexpected error.") });
  }
}

async function userSettingsValuesRoute(req, res, url) {
  const scope = String(url.searchParams.get("scope") || "global");
  const map = url.searchParams.get("map") || "Survival_1";
  const partitionId = url.searchParams.get("partitionId") || "";
  const operation = scope === "engine"
    ? "userSettingsEngineValues"
    : scope === "mapEngine"
      ? "userSettingsMapEngineValues"
      : scope === "partitionEngine"
        ? "userSettingsPartitionEngineValues"
    : scope.startsWith("serverCustom")
      ? "userSettingsServerCustomValues"
    : scope === "partition"
      ? "userSettingsPartitionValues"
      : scope === "map"
        ? "userSettingsMapValues"
        : "userSettingsGlobalValues";
  try {
    const result = await runDune(config, buildDuneArgs(operation, { scope, map, partitionId }), { timeoutMs: 8000, redactOutput: false });
    return json(res, 200, { stdout: settingsOutput(req, result.stdout) });
  } catch (error) {
    return json(res, 500, { error: redact(error?.message || "Unexpected error.") });
  }
}

async function userSettingsSaveRoute(req, res) {
  const body = await readJson(req);
  const payload = userSettingsTaskPayload(body);
  audit(config, req, "maps.user-settings.save", { scope: payload.scope, map: payload.map, partitionId: payload.partitionId, restartMode: payload.restartMode });
  if (body.deferRestart === true) markDeferredRestartPending(config, deferredRestartLabel(payload));
  if (await maybeQueueRestart(req, res, "maps", "userSettingsSaveAndRestart", payload)) return;
  return json(res, 202, { task: startTask(req, "maps", "userSettingsSaveAndRestart", payload) });
}

async function userSettingsResetRoute(req, res) {
  const body = await readJson(req);
  if (body.confirmation !== "RESTORE MAP DEFAULTS") return json(res, 400, { error: "Confirmation phrase required: RESTORE MAP DEFAULTS" });
  const payload = userSettingsTaskPayload({ ...body, values: {} });
  audit(config, req, "maps.user-settings.reset", { scope: payload.scope, map: payload.map, partitionId: payload.partitionId, restartMode: payload.restartMode });
  if (body.deferRestart === true) markDeferredRestartPending(config, deferredRestartLabel(payload));
  if (await maybeQueueRestart(req, res, "maps", "userSettingsResetAndRestart", payload)) return;
  return json(res, 202, { task: startTask(req, "maps", "userSettingsResetAndRestart", payload) });
}

async function userSettingsRawWriteRoute(req, res) {
  const body = await readJson(req);
  const payload = userSettingsTaskPayload({ ...body, values: {}, content: String(body.content || "") });
  audit(config, req, "maps.user-settings.raw-write", { scope: payload.scope, map: payload.map, partitionId: payload.partitionId, restartMode: payload.restartMode });
  if (body.deferRestart === true) markDeferredRestartPending(config, deferredRestartLabel(payload));
  if (await maybeQueueRestart(req, res, "maps", "userSettingsRawAndRestart", payload)) return;
  return json(res, 202, { task: startTask(req, "maps", "userSettingsRawAndRestart", payload) });
}

function userSettingsTaskPayload(body) {
  const scope = ["engine", "mapEngine", "partitionEngine", "global", "map", "partition", "serverCustomGlobal", "serverCustomMap", "serverCustomPartition", "profile"].includes(String(body.scope || "")) ? String(body.scope) : "map";
  const map = String(body.map || "Survival_1");
  const partitionId = String(body.partitionId || "").trim();
  const values = body.values && typeof body.values === "object" && !Array.isArray(body.values) ? body.values : {};
  if (Object.values(values).some(value => typeof value === "string" && /[\0\r\n\v\f\x1c-\x1e\x85\u2028\u2029]/.test(value))
      || String(values.server_login_password ?? "").trim() === "<redacted>"
      || /(?:server_login_password|bgd\.serverloginpassword)[^\r\n]*<redacted>/i.test(String(body.content ?? ""))) {
    throw Object.assign(new Error("Reload the settings and enter a valid value before saving."), { statusCode: 400 });
  }
  // "Restart later": the admin chose to save (and fully materialize to disk)
  // without restarting yet -- distinct from restart:false, which means the
  // change never needed a restart at all. Both end up restartMode:"none" for
  // the task executor, but only this one marks the deferred-restart-pending
  // indicator (see markDeferredRestartPending below).
  const restart = body.restart === false
    ? { restartMode: "none", restartLabel: "saved configuration" }
    : body.deferRestart === true
      ? { restartMode: "none", restartLabel: "deferred until the next battlegroup restart" }
      : restartPayload(scope, map, partitionId);
  return {
    scope,
    map,
    partitionId,
    values,
    content: String(body.content || ""),
    ...restart
  };
}

// Marker for the generic "settings saved, restart deferred" indicator (Maps
// -> Interactive Modifiers/Advanced). Mirrors the Landsraad-specific
// `landsraad-restart-required` file (set by usersettings.py, read at
// server.js:736) but is written here in Node since it applies to any
// UserEngine/UserGame save, not just Landsraad fields. One flag, not one per
// scope/map -- a second deferred save just overwrites since/label.
function deferredRestartPendingPath(config) {
  return resolve(config.repoRoot, "runtime/generated/settings-restart-pending.json");
}

function markDeferredRestartPending(config, label) {
  const path = deferredRestartPendingPath(config);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ pending: true, since: new Date().toISOString(), label }, null, 2));
}

function readDeferredRestartPending(config) {
  try {
    const parsed = JSON.parse(readFileSync(deferredRestartPendingPath(config), "utf8"));
    if (!parsed?.pending) return { pending: false };
    return { pending: true, since: String(parsed.since || ""), label: String(parsed.label || "") };
  } catch {
    return { pending: false };
  }
}

function deferredRestartLabel(payload) {
  if (String(payload.scope).startsWith("serverCustom")) return payload.scope === "serverCustomGlobal" ? "Custom settings" : `Custom settings (${payload.map})`;
  if (payload.scope === "engine" || payload.scope === "mapEngine" || payload.scope === "partitionEngine") return "UserEngine settings";
  if (payload.scope === "global" || payload.scope === "profile") return "UserGame settings";
  return payload.map ? `UserGame settings (${payload.map})` : "UserGame settings";
}

// UserEngine.ini (unlike UserGame.ini) is not per-map: every scope that edits
// it -- "engine" (global), and "mapEngine"/"partitionEngine" (the same file,
// just viewed/edited scoped to one map or partition for convenience) -- has
// to restart every game service to actually apply, not just the map that
// happened to be selected in the editor.
function restartPayload(scope, map, partitionId) {
  if (scope === "profile" || scope === "engine" || scope === "mapEngine" || scope === "partitionEngine" || scope === "global" || scope === "serverCustomGlobal") {
    return { restartMode: "stack", restartLabel: "all game services" };
  }
  const normalizedMap = String(map || "").toLowerCase();
  const normalizedPartition = String(partitionId || "").trim();
  if (normalizedMap === "survival_1" && (!normalizedPartition || normalizedPartition === "1")) {
    return { restartMode: "service", service: "survival", restartLabel: "Survival_1" };
  }
  if ((normalizedMap === "overmap" || normalizedMap.startsWith("deepdesert_")) && (!normalizedPartition || normalizedPartition === "2")) {
    return { restartMode: "service", service: "overmap", restartLabel: "Deep Desert" };
  }
  if (normalizedPartition) {
    return { restartMode: "respawn", target: normalizedPartition, restartLabel: `partition ${normalizedPartition}` };
  }
  return { restartMode: "respawn", target: map, restartLabel: map };
}

async function liveMapMemoryRoute(res) {
  try {
    const snapshot = await memoryBalancer.readLiveSnapshot();
    return json(res, 200, { rows: snapshot.rows, sampledAt: snapshot.sampledAt });
  } catch (error) {
    return json(res, 200, { rows: [], sampledAt: new Date().toISOString(), error: errorTextForViewer(res.req?.authSession, error) });
  }
}

async function autoBackupRoute(req, res) {
  const body = await readJson(req);
  const operation = body.enabled ? "backupAutoEnable" : "backupAutoDisable";
  return task(req, res, "backup", operation, body);
}

async function restartScheduleRoute(req, res) {
  const body = await readJson(req);
  const operation = body.enabled ? "restartScheduleEnable" : "restartScheduleDisable";
  return task(req, res, "server", operation, body);
}

async function ipChangeRestartRoute(req, res) {
  const body = await readJson(req);
  const operation = body.enabled ? "ipChangeRestartEnable" : "ipChangeRestartDisable";
  return task(req, res, "server", operation, body);
}

async function shutdownProtectionRoute(req, res) {
  const body = await readJson(req);
  const operation = body.enabled ? "shutdownProtectionEnable" : "shutdownProtectionDisable";
  return task(req, res, "server", operation, body);
}

async function autoGameUpdateRoute(req, res) {
  const body = await readJson(req);
  if (body.confirmation !== "SAVE AUTO GAME UPDATES") {
    return json(res, 400, { error: "Confirmation phrase required: SAVE AUTO GAME UPDATES" });
  }
  const operation = body.enabled ? "updateAutoEnable" : "updateAutoDisable";
  return task(req, res, "updates", operation, body);
}

async function sietchesUpdateRoute(req, res) {
  const body = await readJson(req);
  const operationByAction = {
    "set-max": "sietchesSetMax",
    "set-active": "sietchesSetActive",
    "set-display": "sietchesSetDisplay",
    "set-password": "sietchesSetPassword",
    "set-settings": "sietchesSetSettings",
    restart: "sietchesRestart",
    sync: "sietchesSync",
    validate: "sietchesValidate",
    reconcile: "sietchesReconcile"
  };
  const operation = operationByAction[String(body.action || "")];
  if (!operation) return json(res, 400, { error: "Unsupported sietch update action" });
  if (operation === "sietchesRestart" && body.confirmation !== "RESTART SIETCH") {
    return json(res, 400, { error: "Confirmation phrase required: RESTART SIETCH" });
  }
  const polarMaximum = operation === "sietchesSetMax" && String(body.map || "").trim().toLowerCase() === "polarcap_1";
  const dangerous = polarMaximum || ["sietchesSetActive", "sietchesSetDisplay", "sietchesSetPassword", "sietchesSetSettings", "sietchesReconcile"].includes(operation);
  if (dangerous && body.confirmation !== "UPDATE SIETCHES") return json(res, 400, { error: "Confirmation phrase required: UPDATE SIETCHES" });
  return task(req, res, "maps", operation, body);
}

async function deepDesertUpdateRoute(req, res) {
  const body = await readJson(req);
  if (body.confirmation !== "UPDATE DEEP DESERT") return json(res, 400, { error: "Confirmation phrase required: UPDATE DEEP DESERT" });
  return task(req, res, "maps", "deepdesertAction", body);
}

async function playerTask(req, res, path, operation, phrase = "") {
  const body = await readJson(req);
  if (phrase && body.confirmation !== phrase) {
    return json(res, 400, { error: `Confirmation phrase required: ${phrase}` });
  }
  if (!applyMutationRateLimit(req, res, `players.${operation}`)) return;
  const playerId = decodeURIComponent(path.split("/")[3]);
  const player = await resolvePlayerGrantTarget(playerId);
  if (["adminSetSkillPoints", "adminSetSkillModule"].includes(operation)) {
    if (!player.online) {
      return json(res, 409, { error: "The player must be online to change skills." });
    }
  }
  return task(req, res, "admin", operation, { ...body, playerId });
}

async function playerTeleportRoute(req, res, path) {
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "players.adminTeleport")) return;
  const playerId = decodeURIComponent(path.split("/")[3]);
  try {
    const payload = await duneDb.teleportPlayer(db, playerId, body, { allowOfflineCoordinates: true });
    if (payload.path === "offline") {
      audit(config, req, "player.teleport.offline", {
        playerId: redact(playerId),
        supported: payload.supported,
        partitionId: payload.result?.partitionId,
        x: payload.result?.x,
        y: payload.result?.y,
        z: payload.result?.z
      });
      return json(res, payload.supported ? 200 : 409, payload);
    }
    buildDuneArgs("adminTeleport", payload);
    audit(config, req, "task.adminTeleport", { ...payload, playerId: redact(payload.playerId) });
    return json(res, 202, { task: startTask(req, "admin", "adminTeleport", payload), message: payload.message });
  } catch (error) {
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function playerIdentityForBan(playerId) {
  const result = await duneDb.listPlayers(db, { q: String(playerId), page: 0, pageSize: 10, includeTotals: false });
  const player = (result.rows || []).find((row) => String(row.actor_id) === String(playerId));
  if (!player) throw Object.assign(new Error("Player not found."), { statusCode: 404 });
  if (!player.fls_id) throw Object.assign(new Error("This player has no stable FLS account ID yet. Ask them to connect once before banning them."), { statusCode: 409 });
  return player;
}

// Own-record scoping for the console's `player` IAM tier.
// Resolves the Discord user's linked character (via the existing
// dune.discord_player_links table -- see integrations/discord/linkProvider.js
// for how a player actually establishes that link, an in-game whisper with a
// one-time code proving ownership, not something this route invents) and, if
// linked, which guild that character currently belongs to.
async function resolveOwnPlayerScope(discordUserId) {
  const linked = await duneDb.getLinkedPlayer(db, discordUserId);
  if (!linked) return { linked: false, playerControllerId: null, guildId: null };
  // dune.guild_members.player_id is keyed by the player CONTROLLER id, not the
  // pawn/actor id (addFactionReputation's landsraad-contribution join in this
  // file uses it the same way, against `guild_members gm on gm.player_id =
  // pc.player_id`). The lookup therefore passes linked.player_controller_id;
  // the pawn id would never match a row, and a linked player who is in a guild
  // would be told "not in a guild" and refused their own guild's roster.
  const guildId = await duneDb.getPlayerGuildId(db, linked.player_controller_id);
  return { linked: true, playerControllerId: linked.player_controller_id, guildId };
}

// Shown to an unlinked `player`-tier session instead of a bare empty list, so
// it's obvious why nothing appears and what to do about it -- points at the
// real, already-shipped linking commands rather than
// inventing a new console-side flow.
const PLAYER_LINK_INSTRUCTIONS = Object.freeze({
  reason: "Your Discord account isn't linked to a player character yet.",
  linkCommand: "/dune player link <character-name>",
  verifyCommand: "/dune player verify <code>",
  message: "In Discord, run /dune player link <your character name>. You'll receive a private in-game whisper with a verification code -- run /dune player verify <code> to finish linking. Once linked, your own player and guild will appear here."
});

async function playerProfileRoute(req, res, path) {
  const playerId = decodeURIComponent(path.split("/")[3]);
  // Own-record scoping: the list routes above are
  // scoped, but this by-id detail route previously took no session at all --
  // a `player`-tier caller could read anyone's profile just by knowing their
  // id, bypassing the list scoping entirely. The id here is a character actor
  // id, so it is compared with the linked character's actor id.
  if (!(await requireOwnPlayerAccess(req, res, playerId, "You can only view your own player profile."))) return;
  return dbJson(res, async () => {
    const profile = await duneDb.playerProfile(db, playerId);
    const fallbackIdentity = profile.player || {};
    const identity = fallbackIdentity.fls_id ? fallbackIdentity : await playerIdentityForBan(playerId).catch(() => fallbackIdentity);
    const ban = playerBanFor(config.repoRoot, identity);
    profile.player = { ...profile.player, is_banned: Boolean(ban), ban: ban || null };
    return profile;
  });
}

async function playerBanRoute(req, res, path) {
  if (!["GET", "POST", "DELETE"].includes(req.method || "GET")) return json(res, 405, { error: "Method not allowed" });
  if (req.method !== "GET" && !applyMutationRateLimit(req, res, `players.${req.method === "POST" ? "ban" : "unban"}`)) return;
  const playerId = decodeURIComponent(path.split("/")[3]);
  // Unlike the other by-id player
  // sub-resource routes, this one's GET branch had
  // no own-record check -- POST/DELETE are already blocked for the `player`
  // tier at the policy layer (players:mutate isn't granted), but GET falls
  // under the generic players:read prefix rule, letting any player-tier
  // session read any other player's ban record/reason.
  if (!(await requireOwnPlayerAccess(req, res, playerId))) return;
  try {
    const player = await playerIdentityForBan(playerId);
    const existing = playerBanFor(config.repoRoot, player);
    if (req.method === "GET") return json(res, 200, { ok: true, banned: Boolean(existing), ban: existing });

    if (req.method === "DELETE") {
      const result = unbanPlayer(config.repoRoot, player.fls_id);
      audit(config, req, "players.unban", { playerId, flsId: player.fls_id, characterName: player.character_name, wasBanned: result.wasBanned });
      return json(res, 200, { ...result, banned: false });
    }

    const body = await readJson(req);
    if (body.confirmation !== "BAN PLAYER") return json(res, 400, { error: "Confirmation phrase required: BAN PLAYER" });
    const result = banPlayer(config.repoRoot, player, { reason: body.reason });
    let enforcement = { enforced: false, reason: "offline" };
    if (String(player.actual_online_status || player.online_status || "").toLowerCase() === "online") {
      enforcement = await playerBanEnforcer.enforcePlayer(player);
    }
    audit(config, req, "players.ban", {
      playerId,
      flsId: player.fls_id,
      accountId: player.account_id,
      characterName: player.character_name,
      reason: result.ban.reason,
      alreadyBanned: result.alreadyBanned,
      enforcement: enforcement.enforced
    });
    return json(res, 200, { ...result, banned: true, enforcement });
  } catch (error) {
    const payload = apiErrorPayload(error, 400);
    audit(config, req, req.method === "DELETE" ? "players.unban" : "players.ban", { playerId, ok: false, error: payload.body.error });
    return json(res, payload.status, payload.body);
  }
}

async function carePackageConfigRoute(req, res) {
  const body = await readJson(req);
  if (body.confirmation !== "SAVE CARE PACKAGE") return json(res, 400, { error: "Confirmation phrase required: SAVE CARE PACKAGE" });
  try {
    const saved = saveCarePackageConfig(config, body);
    audit(config, req, "care-package.config", { supported: true, enabled: saved.enabled, version: saved.version, itemCount: saved.items.length, xp: saved.xp });
    return json(res, 200, saved);
  } catch (error) {
    audit(config, req, "care-package.config", { supported: false, error: redact(error?.message || "Unexpected error.") });
    return json(res, 400, { error: redact(error?.message || "Unexpected error.") });
  }
}

async function carePackageEnableRoute(req, res, enabled) {
  const body = await readJson(req);
  const phrase = enabled ? "ENABLE CARE PACKAGE" : "DISABLE CARE PACKAGE";
  if (body.confirmation !== phrase) return json(res, 400, { error: `Confirmation phrase required: ${phrase}` });
  try {
    const saved = enableCarePackage(config, enabled);
    audit(config, req, enabled ? "care-package.enable" : "care-package.disable", { supported: true, version: saved.version });
    return json(res, 200, saved);
  } catch (error) {
    return json(res, 400, { error: redact(error?.message || "Unexpected error.") });
  }
}

async function carePackageGrantRoute(req, res, path) {
  const playerId = decodeURIComponent(path.split("/")[4]);
  try {
    const body = await readJson(req);
    const { actionId, ...identity } = await resolveCarePackagePlayerIdentity(playerId);
    // Only grant options come from the request. Recipient aliases must not override missing roster fields.
    const result = await grantCarePackage(config, actionId, {
      confirmation: body.confirmation, kitId: body.kitId, source: body.source, grantWhen: body.grantWhen, ...identity
    }, { db });
    audit(config, req, "care-package.grant", { supported: true, playerId, ok: result.ok, grantId: result.id });
    return json(res, result.ok ? 200 : 207, result);
  } catch (error) {
    audit(config, req, "care-package.grant", { supported: false, playerId, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function carePackageEligibleRoute(req, res) {
  try {
    const params = new URL(req.url, "http://localhost").searchParams;
    const players = await duneDb.listAllPlayers(db, {});
    if (players.capabilities?.players === false) return json(res, 501, { supported: false, reason: players.reason || "Player list is unavailable", [PUBLIC_ERROR]: true });
    return json(res, 200, carePackageEligiblePlayers(config, players.rows || [], {
      ruleId: params.get("ruleId") || "",
      onlyEligible: params.get("onlyEligible") === "1"
    }));
  } catch (error) {
    const payload = apiErrorPayload(error);
    return json(res, payload.status, { supported: false, ...payload.body });
  }
}

async function carePackageGrantEligibleRoute(req, res) {
  try {
    const players = await duneDb.listAllPlayers(db, {});
    if (players.capabilities?.players === false) return json(res, 501, { supported: false, reason: players.reason || "Player list is unavailable", [PUBLIC_ERROR]: true });
    const result = await grantEligibleCarePackages(config, players.rows || [], await readJson(req), { db });
    audit(config, req, "care-package.grant-eligible", { supported: true, granted: result.granted, skipped: result.skipped, failed: result.failed });
    return json(res, result.failed ? 207 : 200, result);
  } catch (error) {
    audit(config, req, "care-package.grant-eligible", { supported: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function carePackageRunRoute(req, res) {
  const body = await readJson(req);
  if (body.confirmation !== "RUN CARE PACKAGE SCAN") return json(res, 400, { error: "Confirmation phrase required: RUN CARE PACKAGE SCAN" });
  try {
    const players = await duneDb.listAllPlayers(db, {});
    if (players.capabilities?.players === false) return json(res, 501, { supported: false, reason: players.reason || "Player list is unavailable", [PUBLIC_ERROR]: true });
    const result = await runCarePackageAutoScan(config, players.rows || [], "manual-scan", { db });
    audit(config, req, "care-package.run", { supported: true, ...result, results: undefined });
    return json(res, result.failed ? 207 : 200, result);
  } catch (error) {
    audit(config, req, "care-package.run", { supported: false, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function carePackageRetryRoute(req, res, path) {
  const grantId = decodeURIComponent(path.split("/")[4]);
  try {
    const result = await retryCarePackageGrant(config, grantId, await readJson(req), { db });
    audit(config, req, "care-package.retry", { supported: true, grantId, ok: result.ok, retryGrantId: result.id });
    return json(res, result.ok ? 200 : 207, result);
  } catch (error) {
    audit(config, req, "care-package.retry", { supported: false, grantId, error: redact(error?.message || "Unexpected error.") });
    const payload = apiErrorPayload(error, 400);
    return json(res, payload.status, payload.body);
  }
}

async function carePackageClearHistoryRoute(req, res) {
  const body = await readJson(req);
  const phrase = "CLEAR GRANT HISTORY";
  if (body.confirmation !== phrase) return json(res, 400, { error: `Confirmation phrase required: ${phrase}` });
  try {
    const result = clearCarePackageHistory(config);
    audit(config, req, "care-package.history-clear", { supported: true, removed: result.removed });
    return json(res, 200, result);
  } catch (error) {
    audit(config, req, "care-package.history-clear", { supported: false, error: redact(error?.message || "Unexpected error.") });
    return json(res, 400, { error: redact(error?.message || "Unexpected error.") });
  }
}

async function resolveCarePackagePlayerIdentity(playerId) {
  const target = validatePlayerId(playerId, { allowWildcard: false }).toLowerCase();
  const players = await duneDb.listAllPlayers(db, {});
  const rows = players.rows || [];
  const matches = rows.filter((row) => [row.action_player_id, row.funcom_id, row.fls_id, row.account_id, row.actor_id, row.player_pawn_id]
    .some((value) => String(value || "").toLowerCase() === target));
  if (!matches.length) throw Object.assign(new Error("No player matches this ID. Select a player from the list."), { statusCode: 404 });
  if (matches.length > 1) throw Object.assign(new Error("This ID matches more than one player. Use a unique player ID."), { statusCode: 409 });
  const [player] = matches;
  return {
    actionId: String(player.action_player_id || player.funcom_id || player.fls_id || player.actor_id || player.player_pawn_id || player.account_id),
    accountId: player.account_id || "",
    funcomId: player.funcom_id || "",
    flsId: player.fls_id || "",
    characterName: player.character_name || "",
    actorId: player.actor_id || player.player_pawn_id || "",
    onlineStatus: player.actual_online_status || player.online_status || ""
  };
}

async function resolvePlayerGrantTarget(playerId) {
  const players = await duneDb.listAllPlayers(db, {});
  const rows = players.rows || [];
  const player = findPlayerForLiveAction(rows, playerId);
  if (!player) throw Object.assign(new Error("Player not found."), { statusCode: 404 });
  const actorId = String(player.actor_id || player.player_pawn_id || "");
  if (!actorId) throw Object.assign(new Error("Player has no current actor ID."), { statusCode: 409 });
  await duneDb.resolvePlayerTarget(db, actorId);
  return {
    actionId: String(player.action_player_id || player.funcom_id || player.fls_id || ""),
    funcomId: String(player.funcom_id || player.action_player_id || player.fls_id || ""),
    flsId: String(player.fls_id || player.action_player_id || ""),
    actorId,
    characterName: player.character_name || "",
    online: playerIsOnlineForLiveAction(player)
  };
}

async function deliverAddonPayload(payload, { addonId, requestId } = {}) {
  const target = await resolvePlayerGrantTarget(payload.playerId);
  if (payload.type === "item") {
    if (!target.online) deferAddonDelivery("Player is offline; the item reward will be delivered after they connect.");
    const result = await grantPlayerItem(payload.playerId, {
      itemId: payload.itemId,
      quantity: payload.amount,
      quality: payload.quality
    }, target);
    if (!result.ok) throw new Error(result.warning || "The game did not verify the item reward.");
    return { ok: true, type: payload.type, itemId: payload.itemId, amount: payload.amount, quality: payload.quality };
  }
  if (payload.type === "xp") {
    if (!target.online) deferAddonDelivery("Player is offline; the XP reward will be delivered after they connect.");
    if (!config.mockMode) await runDune(config, buildDuneArgs("adminAddXp", { playerId: target.actionId || payload.playerId, amount: payload.amount }));
    return { ok: true, type: payload.type, amount: payload.amount };
  }
  if (payload.type === "currency") {
    const result = config.mockMode
      ? { amount: payload.amount, currencyId: payload.currencyId }
      : await duneDb.addCurrency(db, target.actorId, { currencyId: payload.currencyId, amount: payload.amount });
    return { ok: true, type: payload.type, amount: Number(result.amount ?? payload.amount), currencyId: Number(result.currencyId ?? payload.currencyId) };
  }
  if (payload.type === "intel") {
    if (target.online) deferAddonDelivery("Player is online; the Intel reward will be delivered safely after they disconnect.");
    const result = config.mockMode
      ? { amount: payload.amount, newValue: payload.amount }
      : await duneDb.addIntel(db, target.actorId, { amount: payload.amount });
    return { ok: true, type: payload.type, amount: Number(result.amount ?? payload.amount), newValue: Number(result.newValue ?? payload.amount), capped: Boolean(result.capped) };
  }
  if (payload.type === "building-unlock") {
    const resolved = resolveCatalogItem(config.repoRoot, { itemId: payload.itemId });
    if (!isBuildingUnlockItem(resolved)) throw new Error("The requested reward is not a verified Building Sets unlock.");
    if (target.actorId) {
      // The game's lock on the matching research entry holds for this delivery too (see duneDb/researchLock.js).
      await duneDb.assertResearchUnlockNotGameLocked(db, target.actorId, resolved.catalogId || resolved.itemId);
      const state = await duneDb.playerBuildingUnlockState(db, target.actorId);
      if (!state.capabilities?.buildingUnlockOwnership) throw new Error("This game database cannot verify building-set ownership.");
      const status = buildingUnlockStatusOf(resolved, { ...state, supported: true });
      if (status === "Owned" || status === "Pending") return { ok: true, type: payload.type, itemId: resolved.itemId, status, alreadyGranted: true };
    }
    const result = await grantPlayerItem(payload.playerId, { itemId: resolved.itemId, quantity: 1 }, target);
    if (!result.ok) throw new Error(result.warning || "The game did not verify the building unlock reward.");
    return { ok: true, type: payload.type, itemId: resolved.itemId, status: target.online ? "Processing" : "Pending" };
  }
  if (payload.type === "message") {
    if (!target.online) deferAddonDelivery("Player is offline; the message will be delivered after they connect.");
    const persona = config.mockMode
      ? { funcomId: "Server#4242", hexFlsId: "5E121CE000000001" }
      : await ensureCarePackageServerPersona(db);
    if (!target.flsId) throw new Error("The online player has no stable message queue identity.");
    if (!config.mockMode) {
      await publishCarePackageWhisper(config, {
        recipientFuncomId: target.funcomId,
        recipientCharacterName: target.characterName,
        recipientQueue: `${target.flsId}_queue`,
        senderFuncomId: persona.funcomId,
        senderHexFlsId: persona.hexFlsId,
        message: payload.message,
        messageId: `addon-${addonId}-${requestId}`.slice(0, 120)
      });
    }
    return { ok: true, type: payload.type, delivered: true };
  }
  throw new Error("Unsupported addon delivery type.");
}

function queryParams(url, names) {
  const out = {};
  for (const name of names) out[name] = url.searchParams.get(name) || "";
  return out;
}

let inventoryRepairRunning = false;

async function playerDbMutation(req, res, path, action, phrase, fn) {
  const playerId = decodeURIComponent(path.split("/")[3]);
  return directDbMutation(req, res, action, phrase, (body) => fn(playerId, body), { playerId });
}

async function playerLandsraadQuestRepairRoute(req, res, path) {
  const playerId = decodeURIComponent(path.split("/")[3]);
  return directDbMutation(req, res, "players.repair-landsraad-quests", "REPAIR LANDSRAAD QUESTS", async () => {
    // Diagnose first so a healthy player does not create a pointless full
    // backup. repairLandsraadQuests repeats the diagnosis and offline check
    // transactionally after the backup, so this preflight is never trusted as
    // authorization to write stale state.
    const diagnosis = await duneDb.inspectLandsraadQuestRepairs(db, playerId);
    if (!diagnosis.repairCount) return diagnosis;
    await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "restore-safety" } });
    const result = await duneDb.repairLandsraadQuests(db, playerId);
    return { ...result, backupCreated: true };
  }, { playerId });
}

// #434: recipes learned through an older console exist in the recipe library only. The preview (GET, read only) lists them; this
// writes their research entries. A character with nothing to repair costs no backup. The offline check runs before the backup
// is spent and again inside the write.
async function recipeResearchRepairRoute(req, res, path) {
  const playerId = decodeURIComponent(path.split("/")[3]);
  return directDbMutation(req, res, "players.crafting-recipes.repair-research", "REPAIR RECIPE RESEARCH", async () => {
    const diagnosis = await duneDb.inspectRecipeResearchRepairs(db, playerId, { forWrite: true });
    if (!diagnosis.repairCount) return { ...diagnosis, dryRun: false };
    await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "restore-safety" } });
    const result = await duneDb.repairRecipeResearch(db, playerId);
    return { ...result, backupCreated: true };
  }, { playerId });
}

function vehicleRepairRestartCommands(target) {
  if (target.partitionMap === "Survival_1") {
    const payload = { partitionId: target.partitionId };
    return { stop: ["sietchesRestartStop", payload], start: ["sietchesRestartStart", payload] };
  }
  if (target.partitionMap === "Overmap") {
    const payload = { service: "overmap" };
    return { stop: ["restartServiceStop", payload], start: ["restartServiceStart", payload] };
  }
  const payload = { target: String(target.partitionId) };
  return { stop: ["mapsDespawn", payload], start: ["mapsSpawn", payload] };
}

function vehicleRepairTargetLabel(target) {
  return target.partitionMap || target.actorMap || `Partition ${target.partitionId}`;
}

async function runVehicleRepairRestartCommand(command) {
  const [operation, payload] = command;
  return runDune(config, buildDuneArgs(operation, payload), { timeoutMs: 30 * 60 * 1000 });
}

async function restartVehicleRepairTargets(targets) {
  const failures = [];
  for (const target of [...targets].reverse()) {
    try {
      await runVehicleRepairRestartCommand(vehicleRepairRestartCommands(target).start);
    } catch (error) {
      failures.push(`${vehicleRepairTargetLabel(target)}: ${redact(error?.message || "restart failed")}`);
    }
  }
  return failures;
}

const vehicleAugmentPartitions = new Set();

async function vehiclePsuAugmentRoute(req, res, path) {
  const [, , , vehiclePart, , modulePart] = path.split("/");
  const vehicleId = Number(vehiclePart);
  const moduleId = Number(modulePart);
  if (![vehicleId, moduleId].every((id) => Number.isSafeInteger(id) && id > 0)) {
    return json(res, 400, { error: "Invalid vehicle or module ID." });
  }
  return directDbMutation(req, res, "vehicles.augment-psu", "EDIT VEHICLE AUGMENTS", async (body) => {
    if (vehicleDeletePending(vehicleId)) throw new Error(VEHICLE_DELETE_PENDING_MESSAGE);
    const target = await duneDb.inspectVehiclePsuAugments(db, vehicleId, moduleId, body);
    if (!target.changed) return { ok: true, changed: false };
    if (!target.partitionMap) throw new Error("The vehicle's managed map could not be resolved.");
    const partition = target.partitionId;
    if (vehicleAugmentPartitions.has(partition)) throw new Error("Another vehicle augment edit is in progress on this map.");
    vehicleAugmentPartitions.add(partition);
    try {
      await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "restore-safety" } });
      const current = await duneDb.inspectVehiclePsuAugments(db, vehicleId, moduleId, body);
      if (vehicleDeletePending(vehicleId)) throw new Error(VEHICLE_DELETE_PENDING_MESSAGE);
      if (current.partitionId !== partition || current.partitionMap !== target.partitionMap ||
          current.ownerId !== target.ownerId || current.templateId !== target.templateId) {
        throw new Error("The vehicle changed during the backup. Re-open the editor and try again.");
      }
      if (!current.changed) return { ok: true, changed: false, backupCreated: true };
      let stopped = false;
      let restartNeeded = false;
      let operationError = null;
      let result;
      try {
        if (current.connected) {
          try {
            await runVehicleRepairRestartCommand(vehicleRepairRestartCommands(current).stop);
            stopped = true;
            restartNeeded = true;
          } catch (error) {
            // A stop can fail after the process has disconnected. Recover the
            // original map in that case, but do not write after a failed stop.
            const observed = await duneDb.observeRefillPartitions(db).catch(() => null);
            restartNeeded = observed?.disconnected.has(partition) === true;
            throw error;
          }
        }
        if (vehicleDeletePending(vehicleId)) throw new Error(VEHICLE_DELETE_PENDING_MESSAGE);
        result = await duneDb.updateVehiclePsuAugments(db, vehicleId, moduleId, body, target, { stoppedByOperation: stopped });
      } catch (error) {
        operationError = error;
      }
      const restartFailures = await restartVehicleRepairTargets(restartNeeded ? [current] : []);
      if (operationError) {
        if (restartFailures.length) throw new Error(`${operationError.message} Map restart failed: ${restartFailures.join("; ")}`);
        throw operationError;
      }
      return {
        ...result,
        backupCreated: true,
        mapRestarted: stopped && !restartFailures.length,
        restartFailures
      };
    } finally {
      vehicleAugmentPartitions.delete(partition);
    }
  }, { vehicleId, moduleId });
}

async function playerVehicleDecayRepairRoute(req, res, path) {
  const playerId = decodeURIComponent(path.split("/")[3]);
  return directDbMutation(req, res, "players.repair-vehicle-decay", "REPAIR VEHICLE DECAY", async (body) => {
    const inspection = await duneDb.inspectVehicleDecayRepair(db, playerId, body);
    if (!inspection.eligible) return duneDb.repairVehicleDecay(db, playerId, body);
    if (!inspection.restartSupported) {
      throw new Error("Vehicle repair cannot safely verify the affected map servers on this database version.");
    }
    const unresolved = inspection.targets.filter((target) => target.partitionId > 0 && !target.partitionMap);
    if (unresolved.length) {
      throw new Error(`Vehicle repair cannot safely resolve ${unresolved.map(vehicleRepairTargetLabel).join(", ")} to a managed map server.`);
    }

    // Vehicles with no partition are stored/unloaded and safe to update. A
    // connected partition is stopped first so its in-memory vehicle state can
    // no longer overwrite PostgreSQL; only partitions stopped here are started
    // again, preserving maps that were already intentionally down.
    const runningTargets = inspection.targets.filter((target) => target.partitionId > 0 && target.connected);
    const stoppedTargets = [];
    let operationError = null;
    let result = null;
    try {
      for (const target of runningTargets) {
        await runVehicleRepairRestartCommand(vehicleRepairRestartCommands(target).stop);
        stoppedTargets.push(target);
      }
      result = await duneDb.repairVehicleDecay(db, playerId, body);
    } catch (error) {
      operationError = error;
    }

    const restartFailures = await restartVehicleRepairTargets(stoppedTargets);
    if (operationError) {
      if (restartFailures.length) {
        throw new Error(`${operationError.message} Affected map restart also failed: ${restartFailures.join("; ")}`);
      }
      throw operationError;
    }
    return {
      ...result,
      mapServersRestarted: stoppedTargets.length,
      restartedMaps: stoppedTargets.map(vehicleRepairTargetLabel),
      restartFailures,
      message: restartFailures.length
        ? `Vehicle durability was repaired, but some affected maps did not restart: ${restartFailures.join("; ")}`
        : stoppedTargets.length
          ? `Vehicle durability was repaired and ${stoppedTargets.length} affected map server${stoppedTargets.length === 1 ? " was" : "s were"} restarted.`
          : "Vehicle durability was repaired. All affected maps were already stopped."
    };
  }, { playerId });
}

async function playerCharacterRecoveryRoute(req, res, path) {
  const playerId = decodeURIComponent(path.split("/")[3]);
  return directDbMutation(req, res, "players.recover-deleted-character", "RECOVER DELETED CHARACTER", async (body) => {
    const diagnosis = await duneDb.inspectDeletedCharacterRecovery(db, playerId);
    const candidate = diagnosis.candidates.find((row) => row.characterStateId === String(body.candidateId || ""));
    if (!candidate) throw new Error("The selected deleted character state was not found. Reload Player Admin and try again.");
    if (!candidate.recoverable) throw new Error("The selected character cannot be recovered because its replacement event, original actors, or Survival partition could not be verified.");
    if (diagnosis.online) throw new Error("Deleted-character recovery requires the player to be offline.");

    await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "restore-safety" } });
    const partitionPayload = { partitionId: candidate.partitionId };
    await runDune(config, buildDuneArgs("sietchesRestartStop", partitionPayload), { timeoutMs: 30 * 60 * 1000 });

    let result;
    let recoveryError;
    try {
      result = await duneDb.recoverDeletedCharacter(db, playerId, candidate.characterStateId);
    } catch (error) {
      recoveryError = error;
    }

    let restartError;
    try {
      await runDune(config, buildDuneArgs("sietchesRestartStart", partitionPayload), { timeoutMs: 30 * 60 * 1000 });
    } catch (error) {
      restartError = error;
    }
    if (recoveryError) throw recoveryError;
    if (restartError) {
      return {
        ...result,
        backupCreated: true,
        mapRestarted: false,
        restartError: redact(restartError?.message || "The Survival partition did not restart."),
        message: `${result.message} Recovery was saved, but the Survival partition did not restart; start it before the player reconnects.`
      };
    }
    return { ...result, backupCreated: true, mapRestarted: true };
  }, { playerId });
}

async function guildPromoteRoute(req, res, path) {
  const parts = path.split("/");
  const guildId = decodeURIComponent(parts[3]);
  const playerId = decodeURIComponent(parts[5]);
  return directDbMutation(req, res, "guilds.promote-member", null, () => duneDb.promoteGuildMember(db, guildId, playerId), { guildId, playerId });
}

async function guildDemoteRoute(req, res, path) {
  const parts = path.split("/");
  const guildId = decodeURIComponent(parts[3]);
  const playerId = decodeURIComponent(parts[5]);
  return directDbMutation(req, res, "guilds.demote-member", null, () => duneDb.demoteGuildMember(db, guildId, playerId), { guildId, playerId });
}

async function guildAddMemberRoute(req, res, path) {
  const guildId = decodeURIComponent(path.split("/")[3]);
  return directDbMutation(req, res, "guilds.add-member", null, async (body) => {
    const settings = await runDune(config, buildDuneArgs("userSettingsMapValues", { map: "Survival_1" }), { timeoutMs: 8000 });
    const maxMembers = parseEffectiveGuildMemberLimit(settings.stdout);
    return duneDb.addGuildMember(db, guildId, body.playerId, body.roleId, maxMembers);
  }, { guildId });
}

async function guildRemoveMemberRoute(req, res, path) {
  const parts = path.split("/");
  const guildId = decodeURIComponent(parts[3]);
  const playerId = decodeURIComponent(parts[5]);
  return directDbMutation(req, res, "guilds.remove-member", null, () => duneDb.removeGuildMember(db, guildId, playerId), { guildId, playerId });
}

async function guildDisbandRoute(req, res, path) {
  const guildId = decodeURIComponent(path.split("/")[3]);
  return directDbMutation(req, res, "guilds.disband", "DISBAND GUILD", () => duneDb.disbandGuild(db, guildId), { guildId });
}

async function inventoryDeleteRoute(req, res, path) {
  const parts = path.split("/");
  const playerId = decodeURIComponent(parts[3]);
  const itemId = decodeURIComponent(parts[5]);
  return directDbMutation(req, res, "players.inventory-delete", "DELETE ITEM", () => duneDb.deleteInventoryItem(db, playerId, itemId), { playerId, itemId });
}

async function inventoryUpdateRoute(req, res, path) {
  const parts = path.split("/");
  const playerId = decodeURIComponent(parts[3]);
  const itemId = decodeURIComponent(parts[5]);
  return directDbMutation(req, res, "players.inventory-update", "SAVE ITEM", (body) => duneDb.updateInventoryItem(db, playerId, itemId, body.values), { playerId, itemId });
}

async function storageGiveItemRoute(req, res, path) {
  const storageId = decodeURIComponent(path.split("/")[3]);
  return directDbMutation(req, res, "storage.give-item", "GIVE ITEM TO STORAGE", async (body) => {
    const resolved = resolveCatalogItem(config.repoRoot, body, { container: true });
    // itemVolume defaults to 0 for any item without catalogued volume data
    // (most weapons/gear/schematics), which giveItemToStorage treats as
    // "skip the volume check" -- the same as it always has for those items.
    // Only items the catalog actually has a volume for (raw/refined
    // resources, components) gain the new volume enforcement.
    const itemVolume = resolved.volume || resolveItemVolume(config.repoRoot, resolved.itemId);
    return duneDb.giveItemToStorage(db, storageId, { ...body, templateId: resolved.itemId, itemVolume }, config.repoRoot);
  }, { storageId });
}

function writeJsonAttachment(res, data, filename) {
  res.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "content-disposition": `attachment; filename="${filename}"`
  });
  // host-view: scrubbed
  res.end(JSON.stringify(bodyForHostView(res.req?.authSession, data)));
}

async function blueprintExportRoute(req, res, path) {
  const idPart = decodeURIComponent(path.split("/")[3]);
  const blueprintId = Number(idPart);
  if (!Number.isFinite(blueprintId) || blueprintId < 1) return json(res, 400, { error: "Invalid blueprint ID" });
  try {
    const data = await exportBlueprint(db, blueprintId);
    const filename = data.name ? `${sanitizeFilename(data.name, "blueprint")}.json` : `blueprint_${blueprintId}.json`;
    writeJsonAttachment(res, data, filename);
  } catch (error) {
    const status = error.unsupported ? 501 : 500;
    return json(res, status, { ok: false, error: redact(error?.message || "Unexpected error."), ...publicMark(error) });
  }
}

async function baseBlueprintDownloadRoute(req, res, path) {
  const idPart = decodeURIComponent(path.split("/")[3]);
  const baseId = Number(idPart);
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  try {
    const data = await duneDb.exportBaseAsBlueprint(db, baseId);
    const owner = sanitizeFilename(data.owner_name || "unknown_player", "unknown_player").replace(/\s+/g, "_");
    const filename = `${owner}_base_${baseId}.json`;
    writeJsonAttachment(res, data, filename);
  } catch (error) {
    const status = error.unsupported ? 501 : 500;
    return json(res, status, { ok: false, error: redact(error?.message || "Unexpected error."), ...publicMark(error) });
  }
}

// A base with a delete queued is frozen from every other write: the hazard a
// queued delete exists to avoid (a live server overwriting the write before
// the flush) applies just as much to a refill or permission edit racing that
// same delete, and reasoning about ordering between independent queues is
// worse than "a base marked for deletion does not change in the meantime."
function baseDeletePending(baseId) {
  return duneDb.listQueuedBaseDeletes(config.repoRoot).some((entry) => entry.baseId === baseId);
}

const BASE_DELETE_PENDING_MESSAGE = "This base has a pending delete queued and cannot be modified. Cancel the delete first.";

// A backed-up base (picked up via the game's base-backup tool) is excluded
// from listBases -- see duneDb.baseIsBackedUp -- because it has no owner and
// its structural rows are only awaiting redeploy or eventual cleanup. A
// direct route call (or a stale bookmarked base id) must not be able to
// modify it just because it slipped past the panel's own filtering.
async function baseBackedUp(baseId) {
  return verifyBaseBackupState(duneDb, db, baseId);
}

const BASE_BACKED_UP_MESSAGE = "This base was picked up into a backup and is no longer claimed. It cannot be modified until the player redeploys it.";

// Refilling fuel/water moments before deleting the base is pointless and
// pollutes the audit log with writes about to be destroyed anyway. Best
// effort: a base with nothing queued throws, which is fine to swallow here.
// Every queue keyed on this base, so a delete does not leave writes aimed at
// rows that are about to disappear. Child access belongs here too: without it
// a queued permission change outlives its base and retries until it exhausts
// its attempts, and the route's baseDeletePending guard can be sidestepped by
// queueing the permission change first and the delete second.
function cancelPendingRefillsForBase(baseId) {
  try { duneDb.cancelQueuedGeneratorRefill(config.repoRoot, baseId); } catch {}
  try { duneDb.cancelQueuedWaterRefill(config.repoRoot, baseId); } catch {}
  try { duneDb.cancelQueuedBaseChildAccess(config.repoRoot, baseId); } catch {}
}

async function baseDeleteRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.delete", "DELETE BASE", async () => {
    // A Give, Fill or Add on a container of this base that has passed its last queue check commits first: wait for it
    // (30 s at most, then 409) so nothing commits into a delete queued after that check. Nothing is queued yet, so a
    // refusal here leaves nothing to undo.
    await duneDb.waitForBaseWritesAndRecheck(baseId, async () => {
      // The wait can take seconds, so the base is judged after it, and again after any write that started meanwhile: a base
      // picked up into a backup is refused (409), a base whose state cannot be read is refused the way the check before this
      // route is (503). Nothing awaits between the last of these and the queue write below.
      try {
        if (await baseBackedUp(baseId)) throw Object.assign(new Error(BASE_BACKED_UP_MESSAGE), { conflict: true });
      } catch (error) {
        if (error.statusCode === 503) error.httpStatus = 503;
        throw error;
      }
    });
    // Reserve the lock with no await between the last re-check and this line: baseDeletePending
    // is a file read, and every other mutation route checks it before doing
    // any of its own work, so a request for this same base landing between
    // "resolve write-safety" and "record the queue entry" below would
    // otherwise read the queue as empty and slip through. This placeholder
    // (map/partitionId unresolved yet) closes that gap immediately; it is
    // either replaced with the real entry (queued path) or removed in the
    // finally below (immediate path, success or failure).
    duneDb.queueBaseDelete(config.repoRoot, { baseId, map: "", partitionId: 0 });
    let queued = false;
    try {
      const target = await duneDb.baseRefillTarget(db, baseId);
      // Same hazard as a refill: a live game server can rewrite its own copy
      // of this base back to Postgres before the delete is ever seen. Queue
      // it instead and let the flush tick apply it once that map is down.
      if (target.queueSupported && !target.writeSafeNow) {
        cancelPendingRefillsForBase(baseId);
        const entry = duneDb.queueBaseDelete(config.repoRoot, {
          baseId,
          map: target.map,
          partitionId: target.partitionId
        });
        queued = true;
        return { ok: true, queued: true, ...entry };
      }
      // Mandatory safety backup before any delete SQL runs, exactly like the
      // raw "Database Query" tool already does for any destructive query --
      // see databaseQuery below. If this throws, deleteBaseCompletely is
      // never called and nothing is touched.
      await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "base-delete" } });
      const result = await duneDb.deleteBaseCompletely(db, baseId);
      // The queued path cancels these before queueing; the immediate path has
      // to do it after the rows are gone, or a queue entry outlives its base
      // and retries against ids that no longer resolve.
      cancelPendingRefillsForBase(baseId);
      return { ...result, backupCreated: true };
    } finally {
      if (!queued) {
        try { duneDb.cancelQueuedBaseDelete(config.repoRoot, baseId); } catch {}
      }
    }
  }, { baseId });
}

async function baseCancelQueuedDeleteRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  return directDbMutation(req, res, "bases.cancel-queued-delete", null,
    () => duneDb.cancelQueuedBaseDelete(config.repoRoot, baseId), { baseId });
}

// Mirrors pendingGeneratorRefillsRoute.
async function pendingBaseDeletesRoute(res) {
  const pending = duneDb.listQueuedBaseDeletes(config.repoRoot);
  const targets = pending.length
    ? await duneDb.partitionRestartTargets(db).catch(() => new Map())
    : new Map();
  const byTarget = new Map();
  for (const entry of pending) {
    const map = entry.map || "Unknown";
    const key = `${map}|${entry.partitionId}`;
    const target = targets.get(entry.partitionId);
    const group = byTarget.get(key) || {
      map,
      partitionId: entry.partitionId,
      partitionMap: target?.map || "",
      dimensionIndex: target?.dimensionIndex ?? 0,
      count: 0
    };
    group.count += 1;
    byTarget.set(key, group);
  }
  return json(res, 200, {
    supported: true,
    total: pending.length,
    pending,
    byTarget: [...byTarget.values()].sort((a, b) => a.map.localeCompare(b.map) || a.partitionId - b.partitionId)
  });
}

async function baseRefillGeneratorsRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  // No confirmation phrase: refilling is additive and reversible, unlike the
  // deletes and overwrites that phrase-gate. Still rate limited and audited.
  return directDbMutation(req, res, "bases.refill-generators", null, async () => {
    const target = await duneDb.baseRefillTarget(db, baseId);
    // A live game server rewrites its own copy of a base back to Postgres on a
    // timer, so refilling a running map now can be overwritten before anyone
    // sees the fuel. Record it instead and let the flush tick apply it once
    // that map is down.
    if (target.queueSupported && !target.writeSafeNow) {
      const entry = duneDb.queueGeneratorRefill(config.repoRoot, {
        baseId,
        map: target.map,
        partitionId: target.partitionId
      });
      return { ok: true, queued: true, ...entry };
    }
    return duneDb.refillBaseGenerators(db, config.repoRoot, baseId);
  }, { baseId });
}

async function basePermissionsRoute(res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  try {
    return json(res, 200, { supported: true, ...(await duneDb.listBasePermissions(db, baseId)) });
  } catch (error) {
    const status = error.unsupported ? 501 : 400;
    const shown = errorTextForViewer(res.req?.authSession, error);
    return json(res, status, { supported: false, error: shown, reason: shown, ...publicMark(error) });
  }
}

async function baseLandClaimRoute(res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(baseId) || baseId < 1 || baseId > Number.MAX_SAFE_INTEGER) {
    return json(res, 400, { error: "Invalid base ID" });
  }
  try {
    return json(res, 200, { supported: true, ...(await duneDb.getBaseLandClaim(db, baseId)) });
  } catch (error) {
    const status = error.unsupported ? 501 : 400;
    const shown = errorTextForViewer(res.req?.authSession, error);
    return json(res, status, { supported: false, error: shown, reason: shown, ...publicMark(error) });
  }
}

async function baseUpdateLandClaimRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(baseId) || baseId < 1 || baseId > Number.MAX_SAFE_INTEGER) {
    return json(res, 400, { error: "Invalid base ID" });
  }
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.update-land-claim", "EDIT LAND CLAIM", async (body) => {
    await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "land-claim-editor" } });
    const result = await duneDb.updateBaseLandClaim(db, baseId, body);
    return { ...result, backupCreated: true };
  }, { baseId });
}

async function basePermissionCandidatesRoute(res, url) {
  try {
    const rows = await duneDb.basePermissionCandidates(db, {
      q: url.searchParams.get("q") || "",
      limit: url.searchParams.get("limit") || 25
    });
    return json(res, 200, { supported: true, rows });
  } catch (error) {
    const status = error.unsupported ? 501 : 400;
    const shown = errorTextForViewer(res.req?.authSession, error);
    return json(res, status, { supported: false, rows: [], error: shown, reason: shown, ...publicMark(error) });
  }
}

// No confirmation phrase, matching the guild mutations and the refill route:
// permissions are reversible from this same editor. Still rate limited and
// audited -- this writes to player property.
//
// The cap is read from live server config on every save rather than baked in,
// exactly as guildAddMemberRoute resolves the guild member limit. Raising it is
// then a settings edit, not a release.
async function baseSetPermissionsRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.set-permissions", null, async (body) => {
    const settings = await runDune(config, buildDuneArgs("userSettingsMapValues", { map: "Survival_1" }), { timeoutMs: 8000 });
    const maxPermissions = parseEffectivePermissionLimit(settings.stdout);
    return duneDb.setBasePermissions(db, baseId, body.entries, maxPermissions);
  }, { baseId });
}

async function baseChildAccessRoute(res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(baseId) || baseId < 1 || baseId > Number.MAX_SAFE_INTEGER) return json(res, 400, { error: "Invalid base ID" });
  try {
    return json(res, 200, { supported: true, ...(await duneDb.listBaseChildAccess(db, baseId)) });
  } catch (error) {
    return json(res, 500, { supported: false, rows: [], error: redact(error?.message || "Unexpected error."), reason: redact(error?.message || "Unexpected error.") });
  }
}

// Queued instead of written immediately when the base's map is currently
// live. Unlike the refill queues this is not about an autosave race -- the
// write would stick -- but a running map never picks up an access_level
// change, so an immediate write leaves the console showing a level the game
// does not enforce until the next restart. Deferring to the map-down window
// keeps the two in agreement. See docs/console/base-child-permissions.md.
async function baseSetChildAccessRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(baseId) || baseId < 1 || baseId > Number.MAX_SAFE_INTEGER) return json(res, 400, { error: "Invalid base ID" });
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.set-child-access", "SET CHILD ACCESS", async (body) => {
    const target = await duneDb.baseRefillTarget(db, baseId);
    if (target.queueSupported && !target.writeSafeNow) {
      const entry = duneDb.queueBaseChildAccess(config.repoRoot, {
        baseId,
        map: target.map,
        partitionId: target.partitionId,
        updates: body.updates
      });
      return { ok: true, queued: true, ...entry };
    }
    return duneDb.setBaseChildAccessLevels(db, baseId, body.updates);
  }, { baseId });
}

async function baseCancelQueuedChildAccessRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(baseId) || baseId < 1 || baseId > Number.MAX_SAFE_INTEGER) return json(res, 400, { error: "Invalid base ID" });
  return directDbMutation(req, res, "bases.cancel-queued-child-access", null,
    () => duneDb.cancelQueuedBaseChildAccess(config.repoRoot, baseId), { baseId });
}

// Mirrors pendingWaterRefillsRoute.
async function pendingChildAccessRoute(res) {
  const pending = duneDb.listQueuedBaseChildAccess(config.repoRoot);
  const targets = pending.length
    ? await duneDb.partitionRestartTargets(db).catch(() => new Map())
    : new Map();
  const byTarget = new Map();
  for (const entry of pending) {
    const map = entry.map || "Unknown";
    const key = `${map}|${entry.partitionId}`;
    const target = targets.get(entry.partitionId);
    const group = byTarget.get(key) || {
      map,
      partitionId: entry.partitionId,
      partitionMap: target?.map || "",
      dimensionIndex: target?.dimensionIndex ?? 0,
      count: 0
    };
    group.count += 1;
    byTarget.set(key, group);
  }
  return json(res, 200, {
    supported: true,
    total: pending.length,
    pending,
    byTarget: [...byTarget.values()].sort((a, b) => a.map.localeCompare(b.map) || a.partitionId - b.partitionId)
  });
}

async function baseSystemCustodianRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.transfer-system-custodian", null, async () => {
    const settings = await runDune(config, buildDuneArgs("userSettingsMapValues", { map: "Survival_1" }), { timeoutMs: 8000 });
    const maxPermissions = parseEffectivePermissionLimit(settings.stdout);
    const custodian = await duneDb.permissionSystemCustodian(db);
    if (custodian.canCreate) await ensureCarePackageServerPersona(db);
    const transferred = await duneDb.transferBaseToSystemCustodian(db, baseId, maxPermissions);
    // A queued permission change carries no ownership snapshot, so one queued
    // against the previous owner would otherwise apply to the base after it
    // changed hands. Discard it rather than replay an authorization decision
    // that was made about a different owner.
    try { duneDb.cancelQueuedBaseChildAccess(config.repoRoot, baseId); } catch {}
    return transferred;
  }, { baseId });
}

// Vehicles are their own permission actor (dune.vehicles.id = dune.actors.id),
// so there is no base-backed-up equivalent to check here -- a vehicle has no
// "picked up" state these routes need to guard against. (It does now have a
// delete-pending state -- see vehicleDeletePending -- checked by the mutation
// routes below, not this read-only one.) The id guard matches intParam's
// contract (see baseWaterRoute/baseInventoryRoute), so a genuine failure in
// the catch is honestly ours.
async function vehiclePermissionsRoute(res, path) {
  const vehicleId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(vehicleId) || vehicleId < 1 || vehicleId > Number.MAX_SAFE_INTEGER) {
    return json(res, 400, { error: "Invalid vehicle ID" });
  }
  try {
    return json(res, 200, { supported: true, ...(await duneDb.listVehiclePermissions(db, vehicleId)) });
  } catch (error) {
    return json(res, 500, { supported: false, error: redact(error?.message || "Unexpected error."), reason: redact(error?.message || "Unexpected error.") });
  }
}

// One vehicle's cargo hold, read-only -- so no directDbMutation wrapper and
// no confirmation phrase, same as baseContainerSlotsRoute. Same id guard as
// vehiclePermissionsRoute above, for the same reason. A schema without the
// inventory tables comes back as a 200 carrying supported:false rather than
// an error status, so the overlay's Retry always means something real.
// repoRoot is passed through only to resolve each item's catalog icon.
async function vehicleStorageRoute(res, path) {
  const vehicleId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(vehicleId) || vehicleId < 1 || vehicleId > Number.MAX_SAFE_INTEGER) {
    return json(res, 400, { error: "Invalid vehicle ID" });
  }
  try {
    // deleteSafety rides along the same way baseContainerSlotsRoute carries
    // its own: it is what lets the overlay disable and explain its delete
    // controls before the operator clicks. The authoritative refusal still
    // happens atomically inside the delete transaction.
    const storage = await duneDb.vehicleStorage(db, vehicleId, { repoRoot: config.repoRoot });
    return json(res, 200, {
      ...storage,
      deleteSafety: await duneDb.vehicleStorageDeleteSafety(db, vehicleId)
    });
  } catch (error) {
    return json(res, 500, { supported: false, error: redact(error?.message || "Unexpected error."), reason: redact(error?.message || "Unexpected error.") });
  }
}

// ---------------------------------------------------------------------------
// Vehicle cargo deletion.
//
// Unlike the base container delete family there is no route-level safety
// pre-check here. The base version's baseContainerDeleteSafety(baseId) call
// is documented dead code on those routes -- the group always defaults to
// "storage", so the branch can never fire, and the real check happens
// atomically downstream. This mirrors the working half of that design without
// the wart: duneDb.resolveVehicleCargoHold takes the lock and refuses a
// blocked vehicle inside the transaction, and vehicleStorageDeleteSafety is
// carried on the READ so the UI can gate ahead of the click.
//
// No safety backup either, unlike vehicleDeleteRoute: these are item rows, not
// a whole vehicle.
// ---------------------------------------------------------------------------

// Matches bigintParam's contract rather than Number()'ing: an item id past
// Number.MAX_SAFE_INTEGER silently rounds, and a destructive request that
// retargets a different row is the worst failure mode available here.
function validVehicleStorageItemId(itemId) {
  return /^[1-9][0-9]*$/.test(itemId) && BigInt(itemId) <= 9223372036854775807n;
}

function parseVehicleStoragePath(path) {
  const vehicleId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(vehicleId) || vehicleId < 1 || vehicleId > Number.MAX_SAFE_INTEGER) return null;
  return vehicleId;
}

async function vehicleStorageItemDeleteRoute(req, res, path) {
  const vehicleId = parseVehicleStoragePath(path);
  const itemId = decodeURIComponent(path.split("/")[6]);
  if (vehicleId === null || !validVehicleStorageItemId(itemId)) {
    return json(res, 400, { error: "Invalid vehicle or item ID" });
  }
  if (vehicleDeletePending(vehicleId)) return json(res, 409, { error: VEHICLE_DELETE_PENDING_MESSAGE });
  return directDbMutation(req, res, "vehicles.storage-item-delete", "DELETE ITEM", async (body) => {
    const count = body?.count === undefined || body?.count === null ? null : Number(body.count);
    return duneDb.deleteVehicleStorageItem(db, vehicleId, itemId, { count });
  }, { vehicleId, itemId });
}

async function vehicleStorageItemsDeleteRoute(req, res, path) {
  const vehicleId = parseVehicleStoragePath(path);
  if (vehicleId === null) return json(res, 400, { error: "Invalid vehicle ID" });
  if (vehicleDeletePending(vehicleId)) return json(res, 409, { error: VEHICLE_DELETE_PENDING_MESSAGE });
  return directDbMutation(req, res, "vehicles.storage-items-delete", "DELETE ITEMS", async (body) => {
    return duneDb.deleteMultipleVehicleStorageItems(db, vehicleId, body?.itemIds);
  }, { vehicleId });
}

async function vehicleStorageAllItemsDeleteRoute(req, res, path) {
  const vehicleId = parseVehicleStoragePath(path);
  if (vehicleId === null) return json(res, 400, { error: "Invalid vehicle ID" });
  if (vehicleDeletePending(vehicleId)) return json(res, 409, { error: VEHICLE_DELETE_PENDING_MESSAGE });
  return directDbMutation(req, res, "vehicles.storage-all-items-delete", "DELETE ALL ITEMS", async () => {
    return duneDb.deleteAllVehicleStorageItems(db, vehicleId);
  }, { vehicleId });
}

async function vehiclePermissionCandidatesRoute(res, url) {
  try {
    const rows = await duneDb.vehiclePermissionCandidates(db, {
      q: url.searchParams.get("q") || "",
      limit: url.searchParams.get("limit") || 25
    });
    return json(res, 200, { supported: true, rows });
  } catch (error) {
    return json(res, 500, { supported: false, rows: [], error: redact(error?.message || "Unexpected error."), reason: redact(error?.message || "Unexpected error.") });
  }
}

// No confirmation phrase, matching baseSetPermissionsRoute: reversible from
// this same editor. Still rate limited and audited -- this writes to player
// property. The cap is read from live server config on every save, same as
// the base route.
async function vehicleSetPermissionsRoute(req, res, path) {
  const vehicleId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(vehicleId) || vehicleId < 1 || vehicleId > Number.MAX_SAFE_INTEGER) {
    return json(res, 400, { error: "Invalid vehicle ID" });
  }
  if (vehicleDeletePending(vehicleId)) return json(res, 409, { error: VEHICLE_DELETE_PENDING_MESSAGE });
  return directDbMutation(req, res, "vehicles.set-permissions", null, async (body) => {
    const settings = await runDune(config, buildDuneArgs("userSettingsMapValues", { map: "Survival_1" }), { timeoutMs: 8000 });
    const maxPermissions = parseEffectivePermissionLimit(settings.stdout);
    return duneDb.setVehiclePermissions(db, vehicleId, body.entries, maxPermissions);
  }, { vehicleId });
}

// No backed-up guard (a vehicle has no such state), but it does check
// delete-pending now -- transferring ownership on a vehicle about to be
// destroyed is exactly the kind of write the pending-delete freeze exists to
// avoid racing.
async function vehicleSystemCustodianRoute(req, res, path) {
  const vehicleId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(vehicleId) || vehicleId < 1 || vehicleId > Number.MAX_SAFE_INTEGER) {
    return json(res, 400, { error: "Invalid vehicle ID" });
  }
  if (vehicleDeletePending(vehicleId)) return json(res, 409, { error: VEHICLE_DELETE_PENDING_MESSAGE });
  return directDbMutation(req, res, "vehicles.transfer-system-custodian", null, async () => {
    const settings = await runDune(config, buildDuneArgs("userSettingsMapValues", { map: "Survival_1" }), { timeoutMs: 8000 });
    const maxPermissions = parseEffectivePermissionLimit(settings.stdout);
    const custodian = await duneDb.permissionSystemCustodian(db);
    if (custodian.canCreate) await ensureCarePackageServerPersona(db);
    return duneDb.transferVehicleToSystemCustodian(db, vehicleId, maxPermissions);
  }, { vehicleId });
}

// Mirrors baseDeletePending: a vehicle with a delete queued is frozen from
// every other write, for the same reason -- the hazard the queue exists to
// avoid (a live server overwriting the write before the flush) applies just
// as much to a permission edit or refuel racing that same delete.
function vehicleDeletePending(vehicleId) {
  return duneDb.listQueuedVehicleDeletes(config.repoRoot).some((entry) => entry.vehicleId === vehicleId);
}

const VEHICLE_DELETE_PENDING_MESSAGE = "This vehicle has a pending delete queued and cannot be modified. Cancel the delete first.";

// Mirrors baseDeleteRoute. No baseBackedUp check: Vehicle Backup and Stored for
// Recovery are lifecycle states deleteVehicleCompletely refuses itself.
async function vehicleDeleteRoute(req, res, path) {
  const vehicleId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(vehicleId) || vehicleId < 1 || vehicleId > Number.MAX_SAFE_INTEGER) {
    return json(res, 400, { error: "Invalid vehicle ID" });
  }
  return directDbMutation(req, res, "vehicles.delete", "DELETE VEHICLE", async () => {
    // Reserve the lock synchronously, before the first await -- same
    // race-closing reasoning as baseDeleteRoute's placeholder queue entry.
    duneDb.queueVehicleDelete(config.repoRoot, { vehicleId, map: "", partitionId: 0 });
    let queued = false;
    try {
      const target = await duneDb.vehicleWriteTarget(db, vehicleId);
      if (target.queueSupported && !target.writeSafeNow) {
        const entry = duneDb.queueVehicleDelete(config.repoRoot, {
          vehicleId,
          map: target.map,
          partitionId: target.partitionId
        });
        queued = true;
        return { ok: true, queued: true, ...entry };
      }
      // Mandatory safety backup before any delete SQL runs, exactly like
      // baseDeleteRoute. If this throws, deleteVehicleCompletely is never
      // called and nothing is touched.
      await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "vehicle-delete" } });
      const result = await duneDb.deleteVehicleCompletely(db, vehicleId);
      return { ...result, backupCreated: true };
    } finally {
      if (!queued) {
        try { duneDb.cancelQueuedVehicleDelete(config.repoRoot, vehicleId); } catch {}
      }
    }
  }, { vehicleId });
}

// Like requireAction, but writes no response: for shaping what a caller who
// already passed the gate is told.
function principalMay(req, action) {
  const session = req.authSession;
  if (!session || !evaluate(session, action)) return false;
  return !req.authApiKey || apiKeys.allows(req.authApiKey, action);
}

// Deletes a vehicle that is Stored for Recovery. Its own route so it carries
// its own action and phrase. Never queued: a stored vehicle is on no map.
async function vehicleStoredDeleteRoute(req, res, path) {
  const vehicleId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(vehicleId) || vehicleId < 1 || vehicleId > Number.MAX_SAFE_INTEGER) {
    return json(res, 400, { error: "Invalid vehicle ID" });
  }
  // Also require vehicles:delete, so Deny vehicles:delete + Allow vehicles:*
  // cannot reach this. handleApi already checked vehicles:stored-delete.
  if (!requireAction(req, res, "vehicles:delete")) return;
  return directDbMutation(req, res, "vehicles.stored-delete", "DELETE STORED VEHICLE", async () => {
    try {
      // Before the backup: see storedVehicleDeletePreflight.
      await duneDb.storedVehicleDeletePreflight(db, vehicleId);
      await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "vehicle-delete" } });
      const result = await duneDb.deleteVehicleCompletely(db, vehicleId, { storedRecoveryOnly: true });
      // Drop an ordinary delete queued while the vehicle was still on a map.
      try { duneDb.cancelQueuedVehicleDelete(config.repoRoot, vehicleId); } catch {}
      return { ...result, backupCreated: true };
    } catch (error) {
      // Who is online is players:read information; withhold it from other callers.
      if (error?.code === duneDb.STORED_VEHICLE_OWNER_ONLINE && !principalMay(req, "players:read")) {
        throw new Error("This stored vehicle cannot be deleted right now. Try again later.");
      }
      throw error;
    }
  }, { vehicleId });
}

async function vehicleCancelQueuedDeleteRoute(req, res, path) {
  const vehicleId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(vehicleId) || vehicleId < 1 || vehicleId > Number.MAX_SAFE_INTEGER) {
    return json(res, 400, { error: "Invalid vehicle ID" });
  }
  return directDbMutation(req, res, "vehicles.cancel-queued-delete", null,
    () => duneDb.cancelQueuedVehicleDelete(config.repoRoot, vehicleId), { vehicleId });
}

// Mirrors pendingBaseDeletesRoute.
async function pendingVehicleDeletesRoute(res) {
  const pending = duneDb.listQueuedVehicleDeletes(config.repoRoot);
  const targets = pending.length
    ? await duneDb.partitionRestartTargets(db).catch(() => new Map())
    : new Map();
  const byTarget = new Map();
  for (const entry of pending) {
    const map = entry.map || "Unknown";
    const key = `${map}|${entry.partitionId}`;
    const target = targets.get(entry.partitionId);
    const group = byTarget.get(key) || {
      map,
      partitionId: entry.partitionId,
      partitionMap: target?.map || "",
      dimensionIndex: target?.dimensionIndex ?? 0,
      count: 0
    };
    group.count += 1;
    byTarget.set(key, group);
  }
  return json(res, 200, {
    supported: true,
    total: pending.length,
    pending,
    byTarget: [...byTarget.values()].sort((a, b) => a.map.localeCompare(b.map) || a.partitionId - b.partitionId)
  });
}

async function baseCancelQueuedRefillRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  return directDbMutation(req, res, "bases.cancel-queued-refill", null,
    () => duneDb.cancelQueuedGeneratorRefill(config.repoRoot, baseId), { baseId });
}

// Grouped per (map, partition) so the Bases banner, the Maps panel badges, and
// the battlegroup buttons all read the same counts from one call. Grouping by
// map alone is not enough: a Sietch partition of Survival_1 needs its own
// container restarted, which restarting the map's primary service would not do.
//
// Each group also carries the partition's world_partition identity, resolved
// here rather than stored on the queue entry: the entry's own map name comes
// from dune.actors and is a different namespace (see partitionRestartTargets),
// resolving live keeps entries queued before this existed working, and it cannot
// go stale if a partition is reassigned.
async function pendingGeneratorRefillsRoute(res) {
  const pending = duneDb.listQueuedGeneratorRefills(config.repoRoot);
  // Counts must still render when the database is unreachable -- which is
  // precisely when a battlegroup is down and the queue matters most.
  const targets = pending.length
    ? await duneDb.partitionRestartTargets(db).catch(() => new Map())
    : new Map();
  const byTarget = new Map();
  for (const entry of pending) {
    const map = entry.map || "Unknown";
    const key = `${map}|${entry.partitionId}`;
    const target = targets.get(entry.partitionId);
    const group = byTarget.get(key) || {
      map,
      partitionId: entry.partitionId,
      partitionMap: target?.map || "",
      dimensionIndex: target?.dimensionIndex ?? 0,
      count: 0
    };
    group.count += 1;
    byTarget.set(key, group);
  }
  return json(res, 200, {
    supported: true,
    total: pending.length,
    pending,
    byTarget: [...byTarget.values()].sort((a, b) => a.map.localeCompare(b.map) || a.partitionId - b.partitionId)
  });
}

// Enrollment state for the Bases panel's auto-refill toggle. Like the pending
// counts above, this still answers when the database is unreachable: the
// enrollment list is a file, and only `supported` needs a live connection.
async function basesAutoRefillStateRoute(res) {
  const supported = await duneDb.supportsGeneratorRefillQueue(db).catch(() => false);
  return json(res, 200, { supported, ...autoRefillPublicState(config.repoRoot) });
}

// Tuning shared by both auto-refill scanners. Answers with the database down,
// like basesAutoRefillStateRoute above: this is a file, not a query.
async function basesAutoRefillSettingsRoute(res) {
  return json(res, 200, autoRefillSettingsView(config.repoRoot));
}

// Console-owned configuration, so it follows the settings routes (plain handler
// plus an explicit audit) rather than directDbMutation's confirmation machinery.
// Unlike the per-base toggles below it IS rate limited, matching
// exchangeConfigSaveRoute: this retunes every enrolled base at once.
async function basesAutoRefillSettingsSaveRoute(req, res) {
  // Before readJson, so a client spamming this never gets its body parsed.
  if (!applyMutationRateLimit(req, res, "bases.auto-refill-settings")) return;
  const body = await readJson(req);
  try {
    const saved = saveAutoRefillSettings(config.repoRoot, body);
    // A shortened interval must pull the armed scan in, or the change looks
    // like it did nothing until the old interval elapses. Both no-op otherwise.
    const nextRunAt = clampAutoRefillNextRun(config.repoRoot);
    const waterNextRunAt = clampAutoRefillWaterNextRun(config.repoRoot);
    audit(config, req, "bases.auto-refill-settings", { ...saved, nextRunAt, waterNextRunAt });
    return json(res, 200, { ok: true, ...autoRefillSettingsView(config.repoRoot), nextRunAt, waterNextRunAt });
  } catch (error) {
    return json(res, error?.statusCode === 400 ? 400 : 500, {
      ok: false,
      error: redact(error?.message || "Unexpected error.")
    });
  }
}

// Console-owned configuration rather than a database mutation, so this follows
// the settings routes (plain handler plus an explicit audit) instead of
// directDbMutation's confirmation-phrase machinery.
async function baseAutoRefillToggleRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  const body = await readJson(req);
  if (typeof body.enabled !== "boolean") {
    return json(res, 400, { error: "Auto-refill enabled must be true or false." });
  }
  // Only enabling is blocked -- turning auto-refill off is harmless and does
  // not race a pending delete the way a new automated write would.
  if (body.enabled && baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (body.enabled && await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  // Checked on the server too, not just hidden in the UI. Without
  // dune.world_partition a queued refill cannot wait for a safe window, so an
  // automated refill would write straight into a possibly-live base.
  if (body.enabled && !(await duneDb.supportsGeneratorRefillQueue(db).catch(() => false))) {
    return json(res, 501, {
      error: "Auto-refill needs the pending-refill queue, which requires dune.world_partition on this database.",
      [PUBLIC_ERROR]: true
    });
  }
  try {
    const result = setBaseAutoRefill(config.repoRoot, baseId, body.enabled);
    audit(config, req, "bases.auto-refill", { baseId, enabled: result.enabled, total: result.total });
    return json(res, 200, result);
  } catch (error) {
    return json(res, 400, { ok: false, error: redact(error?.message || "Unexpected error.") });
  }
}

async function baseWaterRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  // Same reasoning as baseInventoryRoute: match intParam so bad input stays a
  // 400 and the catch is left to genuine failures.
  if (!Number.isInteger(baseId) || baseId < 1 || baseId > Number.MAX_SAFE_INTEGER) {
    return json(res, 400, { error: "Invalid base ID" });
  }
  try {
    // A schema that cannot back this comes through as a 200 carrying
    // supported:false, the same capability shape listBases and baseInventory
    // use -- so an error status here means only a real failure, and the tab's
    // Retry always has something it could fix.
    const water = await duneDb.baseWater(db, baseId);
    if (!water.supported || config.mockMode) return json(res, 200, water);
    try {
      const rows = await duneDb.baseWaterCargo(db, baseId);
      if (!rows.length) return json(res, 200, water);
      const queued = new Set(duneDb.listQueuedWaterRefills(config.repoRoot).map((entry) => entry.vehicleId));
      const enabled = readAutoRefillWaterState(config.repoRoot).cargo || {};
      const canManage = principalMay(req, "vehicles:mutate") && !baseDeletePending(baseId);
      return json(res, 200, {
        ...water,
        waterCargo: rows.map((row) => ({
          ...row,
          canManage: canManage && !vehicleDeletePending(row.vehicleId),
          queued: queued.has(row.vehicleId),
          autoRefillEnabled: Boolean(enabled[row.vehicleId]),
          stalled: Boolean(enabled[row.vehicleId]?.stalledAt)
        }))
      });
    } catch (error) {
      return json(res, 200, { ...water, waterCargoError: redact(error?.message || "Water cargo could not be read.") });
    }
  } catch (error) {
    return json(res, 500, { supported: false, error: redact(error?.message || "Unexpected error."), reason: redact(error?.message || "Unexpected error.") });
  }
}

async function waterCargoMutationRoute(req, res, path) {
  const [, , , basePart, , vehiclePart] = path.split("/");
  const baseId = Number(basePart);
  const vehicleId = Number(vehiclePart);
  if (![baseId, vehicleId].every((id) => Number.isSafeInteger(id) && id > 0)) {
    return json(res, 400, { error: "Invalid water cargo target." });
  }
  return directDbMutation(req, res, "vehicles.water-cargo", null, async (body) => {
    const cargo = (await duneDb.baseWaterCargo(db, baseId)).find((row) => row.vehicleId === vehicleId);
    if (!cargo) throw new Error("That water cargo container is unavailable at this base.");
    const pending = duneDb.listQueuedWaterRefills(config.repoRoot).find((row) => row.vehicleId === vehicleId);
    if (body.operation === "cancel") {
      if (!pending) throw new Error("That vehicle has no queued water refill.");
      return duneDb.cancelQueuedWaterRefill(config.repoRoot, pending.baseId, vehicleId);
    }
    if (body.operation === "auto-refill" && body.enabled === false) {
      return setCargoAutoRefillWater(config.repoRoot, baseId, vehicleId, false);
    }
    if (baseDeletePending(baseId) || vehicleDeletePending(vehicleId)) {
      throw new Error("Water cargo cannot be refilled while this base or vehicle has a delete queued.");
    }
    if (body.operation === "auto-refill" && body.enabled === true) {
      const result = setCargoAutoRefillWater(config.repoRoot, baseId, vehicleId, true);
      if (result.newlyEnabled) await autoRefillWaterScheduler.scanNow(baseId, { vehicleId }).catch(() => {});
      return result;
    }
    if (body.operation !== "refill") throw new Error("Unsupported water cargo operation.");
    if (pending) return { ok: true, queued: true, ...pending };
    const target = await duneDb.vehicleWriteTarget(db, vehicleId);
    if (!target.queueSupported) throw new Error("Water cargo refill needs map status support.");
    if (target.writeSafeNow) return duneDb.refillBaseWaterCargo(db, baseId, vehicleId);
    const entry = duneDb.queueWaterRefill(config.repoRoot, { baseId, vehicleId, map: target.map, partitionId: target.partitionId });
    return { ok: true, queued: true, ...entry };
  }, { baseId, vehicleId });
}

// Read-only, so no directDbMutation wrapper and no confirmation phrase.
// repoRoot is passed through only to resolve each item's catalog icon.
async function baseInventoryRoute(res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  // Matches intParam's contract rather than just isFinite: 4.5 and 1e20 both
  // clear a finite/>=1 check and then throw inside baseInventory. Rejecting
  // them here keeps bad client input on 400 and leaves the catch below for
  // failures that are genuinely ours.
  if (!Number.isInteger(baseId) || baseId < 1 || baseId > Number.MAX_SAFE_INTEGER) {
    return json(res, 400, { error: "Invalid base ID" });
  }
  try {
    // A schema without the inventory tables comes back as a 200 carrying
    // supported:false, the same capability shape listBases uses -- only a real
    // failure is an error status, so the tab's retry always means something.
    return json(res, 200, await duneDb.baseInventory(db, baseId, { repoRoot: config.repoRoot }));
  } catch (error) {
    // Nothing reaching here is the caller's fault: the id is already validated
    // and an unsupported schema returns a 200 above, so what is left is a query
    // or connection failure.
    return json(res, 500, { supported: false, error: redact(error?.message || "Unexpected error."), reason: redact(error?.message || "Unexpected error.") });
  }
}

// One container's slots, fetched when the contents modal opens rather than
// folded into baseInventoryRoute -- see baseContainerSlots for why (slots
// roughly triple that response, on a tab that loads per base expand).
async function baseContainerSlotsRoute(res, path) {
  const parts = path.split("/");
  const baseId = Number(decodeURIComponent(parts[3]));
  const placeableId = Number(decodeURIComponent(parts[5]));
  // Same intParam-matching validation baseInventoryRoute uses, for both ids.
  for (const id of [baseId, placeableId]) {
    if (!Number.isInteger(id) || id < 1 || id > Number.MAX_SAFE_INTEGER) {
      return json(res, 400, { error: "Invalid base or container ID" });
    }
  }
  try {
    const slots = await duneDb.baseContainerSlots(db, baseId, placeableId);
    // deleteSafety and addSafety are deliberately resolved via two separate
    // functions with two separate policies (see baseContainerAddSafety's own
    // comment above) -- not one shared resolve the way this used to work,
    // since Add (upstream's route) still requires a stopped map and
    // Delete/Give/Fill (this fork's #347 work) no longer do. deleteSafety
    // keeps its name rather than being generalised: it is read across the
    // API client, the tab, four test files and two docs pages, and an
    // additive twin buys everything a rename would without needing a
    // lockstep frontend/backend deploy.
    return json(res, 200, {
      ...slots,
      deleteSafety: baseContainerDeleteSafety(baseId, slots.group),
      addSafety: await baseContainerAddSafety(baseId, slots.group)
    });
  } catch (error) {
    return json(res, 500, { supported: false, error: redact(error?.message || "Unexpected error."), reason: redact(error?.message || "Unexpected error.") });
  }
}

// Add and Delete are gated by two DELIBERATELY DIFFERENT policies, not one
// shared decision tree, and that is intentional -- not an oversight left
// over from a merge. Add is upstream's own route (`addBaseContainerItem`,
// upstream PR #172) and keeps upstream's original map-safety requirement
// exactly as upstream designed it: a specific inventory row may move,
// merge, or disappear before a deferred operation runs, so upstream chose
// to refuse the write until the owning map is verified safely stopped.
// Delete/Give/Fill (this fork's own #347 work, below) removed that same
// requirement after live testing (corrected 2026-08-19, see
// baseContainerDeleteSafety's own comment) found the underlying premise
// does not hold for this fork's implementation: the live game engine only
// reads/claims a container's item rows from Postgres at server startup, so
// a database-side write while the map stays running is durably correct
// immediately and simply invisible in-game until the next restart -- not a
// live-sync hazard. Rather than retroactively impose that finding onto
// upstream's own route (which upstream's own docs and design rationale
// still assume the opposite), the two policies are kept explicitly separate
// here, one per route family, so a future re-sync with upstream does not
// have to re-litigate which one is "right" -- they are both right, for the
// route each one governs.

// ---- Add (upstream's addBaseContainerItem route only) ----

const BASE_CONTAINER_ADD_WORDING = {
  group: "Adding items is available only for Storage containers. Crafting and Refining contents are read-only to protect active jobs.",
  unsupported: "The console cannot verify that this base's map is safely stopped, so adding items is disabled.",
  running: "adding stored items",
  failed: "The console could not verify that this base's map is safely stopped, so adding items is disabled."
};

// Resolves the live-map state for the add-item safety check only. Delete
// below does not call this -- see baseContainerDeleteSafety.
async function resolveBaseContainerAddSafety(baseId, group = "storage") {
  if (group && group !== "storage") return { groupOk: false };
  try {
    const target = await duneDb.baseRefillTarget(db, baseId);
    return {
      groupOk: true,
      known: Boolean(target.queueSupported),
      writeSafeNow: Boolean(target.queueSupported) && Boolean(target.writeSafeNow),
      map: target.map || "",
      partitionId: target.partitionId || 0,
      threw: false
    };
  } catch {
    return { groupOk: true, known: false, writeSafeNow: false, map: "", partitionId: 0, threw: true };
  }
}

async function baseContainerAddSafety(baseId, group = "storage") {
  const resolved = await resolveBaseContainerAddSafety(baseId, group);
  const wording = BASE_CONTAINER_ADD_WORDING;
  if (!resolved.groupOk) {
    return { safe: false, known: true, map: "", partitionId: 0, reason: wording.group };
  }
  const map = resolved.map || "";
  const partitionId = resolved.partitionId || 0;
  if (!resolved.known) {
    return {
      safe: false,
      known: false,
      map: resolved.threw ? "" : map,
      partitionId: resolved.threw ? 0 : partitionId,
      reason: resolved.threw ? wording.failed : wording.unsupported
    };
  }
  if (!resolved.writeSafeNow) {
    const location = `${map || "This base's map"}${partitionId ? ` · Partition ${partitionId}` : ""}`;
    return { safe: false, known: true, map, partitionId, reason: `${location} is running. Stop that map before ${wording.running}.` };
  }
  return { safe: true, known: true, map, partitionId, reason: "" };
}

// ---- Delete/Give/Fill (this fork's #347 work) ----
//
// Historical note (found during manual testing, corrected 2026-08-19): this
// used to also require the owning map to be verified safely stopped before
// allowing a delete, on the theory that a running map's own autosave could
// resurrect or conflict with a row deleted out-of-band. That theory does not
// hold in practice -- confirmed via the same hours of live testing that
// established the standalone Storage tab's own delete route
// (storageRemoveItemsRoute/removeItemsFromStorage), which has never gated on
// map state at all. The live game server's own in-memory/encrypted state is
// only ever refreshed from Postgres at map start, not re-read mid-session --
// so a database-side delete while the map is running is exactly as safe as
// Give/Fill's own inserts already are: durably correct in the database
// immediately, simply not reflected in-game (or, for a delete, not removed
// from what the live map still shows) until the next restart. This function
// now only enforces the Storage-vs-Crafting/Refining group restriction,
// which is a real, still-current concern (an active crafting job can
// reference a Refining/Crafting inventory's item rows) -- kept as its own
// function, and `deleteSafety` kept as the response shape every caller
// already expects, so this stays a single, easy-to-find place if a real
// live-sync hazard is ever found and the map-state check needs to come back.
//
// Found during code review (2026-08-19): every mutation-route caller below
// (baseContainerItemDeleteRoute, baseContainerItemsDeleteRoute,
// baseContainerAllItemsDeleteRoute) calls this with only `baseId`, so
// `group` always defaults to "storage" and the `group !== "storage"` branch
// below can never actually fire from any of them -- misleading, dead code
// at those three call sites specifically (harmless, not a real gap: every
// one of them still goes on to call a duneDb function --
// deleteBaseContainerItem/deleteMultipleBaseContainerItems/
// deleteAllBaseContainerItems -- that re-verifies the same group
// restriction itself, atomically, inside resolveOwnedStorageContainer or
// its own equivalent check, so a non-storage container is still correctly
// rejected either way). Only baseContainerSlotsRoute (below) passes a real,
// already-known group and gets a real answer from this check -- that
// caller uses the result purely for display (whether the UI should show
// delete as available), not as a gate before a mutation. Left unchanged
// rather than "fixed" to add a real group check to the three mutation
// routes above: doing so would mean fetching the container's group via an
// extra, non-authoritative query before every delete purely to produce a
// slightly friendlier error message on a path the atomic downstream check
// already covers correctly -- not worth the added round trip for a
// pre-check whose verdict was never actually load-bearing.
function baseContainerDeleteSafety(baseId, group = "storage") {
  if (group && group !== "storage") {
    return {
      safe: false,
      known: true,
      map: "",
      partitionId: 0,
      reason: "Item deletion is available only for Storage containers. Crafting and Refining contents are read-only to protect active jobs."
    };
  }
  return { safe: true, known: true, map: "", partitionId: 0, reason: "" };
}

// Phrase-gated, unlike the refills above: this destroys a player's stored item
// and there is no undo short of a database restore.
//
// Deliberately not queued: inventory rows can change before a deferred delete
// is applied. Instead, deletion is allowed only when the owning map is known to
// be safely down. The safety check is repeated here immediately before the
// write; disabling the UI alone is never a security or consistency boundary.
async function baseContainerItemDeleteRoute(req, res, path) {
  const parts = path.split("/");
  const baseId = Number(decodeURIComponent(parts[3]));
  const placeableId = Number(decodeURIComponent(parts[5]));
  const itemId = decodeURIComponent(parts[7]);
  for (const id of [baseId, placeableId]) {
    if (!Number.isInteger(id) || id < 1 || id > Number.MAX_SAFE_INTEGER) {
      return json(res, 400, { error: "Invalid base, container, or item ID" });
    }
  }
  if (!/^[1-9][0-9]*$/.test(itemId) || BigInt(itemId) > 9223372036854775807n) {
    return json(res, 400, { error: "Invalid base, container, or item ID" });
  }
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.container-item-delete", "DELETE ITEM", async (body) => {
    const count = body?.count === undefined || body?.count === null ? null : Number(body.count);
    const safety = await baseContainerDeleteSafety(baseId);
    if (!safety.safe) throw new Error(safety.reason);
    const result = await duneDb.deleteBaseContainerItem(db, baseId, placeableId, itemId, { count });
    return { ...result, deleteSafety: safety };
  }, { baseId, placeableId, itemId });
}

// Phrase-gated despite being additive, unlike the refills below. An item that
// lands in a player's storage is an economy write with no in-game undo, and
// storage.give-item already sets the precedent that item creation carries a
// phrase. The phrase is deliberately distinct from "GIVE ITEM TO STORAGE" so a
// client replaying a give-item body cannot satisfy this gate.
//
// Same stopped-map rule as the delete above (upstream's original design,
// preserved for this route only -- see baseContainerAddSafety's own comment
// for why this route keeps the map check while Give/Fill/Delete below do
// not), re-checked inside the mutation immediately before the write for the
// same reason: disabling the UI alone is never a security or consistency
// boundary.
async function baseContainerItemAddRoute(req, res, path) {
  const parts = path.split("/");
  const baseId = Number(decodeURIComponent(parts[3]));
  const placeableId = Number(decodeURIComponent(parts[5]));
  for (const id of [baseId, placeableId]) {
    if (!Number.isInteger(id) || id < 1 || id > Number.MAX_SAFE_INTEGER) {
      return json(res, 400, { error: "Invalid base or container ID" });
    }
  }
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.container-item-add", "ADD ITEM TO CONTAINER", async (body) => {
    const safety = await baseContainerAddSafety(baseId);
    if (!safety.safe) throw new Error(safety.reason);
    // Spread order matters: the catalog-resolved id must win over whatever
    // templateId the client sent alongside an itemName.
    const resolved = resolveCatalogItem(config.repoRoot, body, { container: true });
    const result = await duneDb.addBaseContainerItem(db, baseId, placeableId, { ...body, templateId: resolved.itemId }, config.repoRoot);
    return { ...result, addSafety: safety };
  }, { baseId, placeableId });
}

// Same phrase-gate as baseContainerItemDeleteRoute above -- deletes several
// whole stacks (identified by itemIds in the body) from one storage
// container in a single confirmation, instead of one confirmation per item.
// Ownership is re-verified inside deleteMultipleBaseContainerItems itself
// (claim-CTE, storage-group only); this route only validates the path
// segments and applies the same pending-delete/backed-up/storage-group
// guards every other base container mutation route already applies (no
// map-liveness check -- see baseContainerDeleteSafety's own comment for why
// that check was removed 2026-08-19).
function parseBaseContainerPath(path) {
  const parts = path.split("/");
  const baseId = Number(decodeURIComponent(parts[3]));
  const placeableId = Number(decodeURIComponent(parts[5]));
  for (const id of [baseId, placeableId]) {
    if (!Number.isInteger(id) || id < 1 || id > Number.MAX_SAFE_INTEGER) return null;
  }
  return { baseId, placeableId };
}

async function baseContainerItemsDeleteRoute(req, res, path) {
  const parsed = parseBaseContainerPath(path);
  if (!parsed) return json(res, 400, { error: "Invalid base or container ID" });
  const { baseId, placeableId } = parsed;
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.container-items-delete", "DELETE ITEMS", async (body) => {
    const safety = await baseContainerDeleteSafety(baseId);
    if (!safety.safe) throw new Error(safety.reason);
    const result = await duneDb.deleteMultipleBaseContainerItems(db, baseId, placeableId, body?.itemIds);
    return { ...result, deleteSafety: safety };
  }, { baseId, placeableId });
}

// Same phrase-gate -- clears every item currently in one storage container
// in a single confirmation. The item list to delete is read fresh inside
// deleteAllBaseContainerItems's own transaction, not passed in by this
// route, so a stale client-side snapshot can never narrow or widen what
// "all" means. No map-liveness check -- see baseContainerDeleteSafety's own
// comment for why that check was removed 2026-08-19.
async function baseContainerAllItemsDeleteRoute(req, res, path) {
  const parsed = parseBaseContainerPath(path);
  if (!parsed) return json(res, 400, { error: "Invalid base or container ID" });
  const { baseId, placeableId } = parsed;
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.container-all-items-delete", "DELETE ALL ITEMS", async () => {
    const safety = await baseContainerDeleteSafety(baseId);
    if (!safety.safe) throw new Error(safety.reason);
    const result = await duneDb.deleteAllBaseContainerItems(db, baseId, placeableId);
    return { ...result, deleteSafety: safety };
  }, { baseId, placeableId });
}

// Give/Fill are pure inserts -- no existing row is ever touched. Per
// INC-2026-07-31-001, inserted rows are simply not visible in-game until the
// Survival server restarts; that is a visibility gap, not a live-sync
// hazard. baseContainerDeleteSafety's own map-liveness check was removed
// 2026-08-19 for the same reason (see its comment) -- neither Give/Fill nor
// Delete require a stopped map now (Add, above, is the one exception that
// still does -- it is upstream's own route/design, kept as upstream shipped
// it).
//
// Ownership verification previously happened here, via a separate,
// unlocked baseContainerOwnedStorageId() call to baseContainerSlots()
// *before* opening the write transaction, then handed the bare placeableId
// into giveItemToStorage/fillItemToStorage/giveMultipleItemsToStorage's own
// actor_id-only lookup (`order by id limit 1`, no group filter, no
// multi-inventory guard). Found during code review (2026-08-19): that was a
// real TOCTOU gap (ownership/group verified in one query, the row resolved
// and written in a later, completely separate transaction, with nothing
// preventing the base's ownership or the container's group from changing in
// between) and a real multi-inventory ambiguity gap (that actor_id lookup
// silently picks whichever inventory row sorts first if a storage-group
// placeable is ever found to back more than one qualifying inventory,
// instead of throwing the way resolveOwnedStorageContainer already does for
// Delete). baseContainerOwnedStorageId() is removed; each route below now
// calls giveItemToBaseContainer/fillItemToBaseContainer/
// giveMultipleItemsToBaseContainer directly with (baseId, placeableId),
// which resolve ownership, lock the row, and write in one atomic
// transaction via resolveOwnedStorageContainer -- exactly like Delete
// already does.
async function baseContainerGiveItemRoute(req, res, path) {
  const parsed = parseBaseContainerPath(path);
  if (!parsed) return json(res, 400, { error: "Invalid base or container ID" });
  const { baseId, placeableId } = parsed;
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.container-give-item", "GIVE ITEM TO STORAGE", async (body) => {
    // The locked destination determines the allowed item list and capacity limits.
    const resolved = resolveContainerCatalogItem(config.repoRoot, body);
    const itemVolume = resolved.volume || resolveItemVolume(config.repoRoot, resolved.itemId);
    return duneDb.giveItemToBaseContainer(db, baseId, placeableId, { ...body, templateId: resolved.itemId, itemVolume }, config.repoRoot);
  }, { baseId, placeableId });
}

async function baseContainerGiveItemsRoute(req, res, path) {
  const parsed = parseBaseContainerPath(path);
  if (!parsed) return json(res, 400, { error: "Invalid base or container ID" });
  const { baseId, placeableId } = parsed;
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.container-give-items", "GIVE ITEMS TO STORAGE", async (body) => {
    // Length checked BEFORE any per-item processing -- mirrors giveItemsRoute's
    // own guard (server.js:3701). Found during PR #349's own Layer 3 audit
    // (Security hat): resolveCatalogItem/resolveItemVolume each do a
    // synchronous readFileSync+JSON.parse of the ~2600-item admin catalog per
    // call, so validating the 50-item cap only inside
    // giveMultipleItemsToBaseContainer (after every item below had already
    // been resolved against the catalog) let an oversized batch force tens
    // of seconds of synchronous, event-loop-blocking file I/O before ever
    // being rejected -- a real, trivially reachable DoS against every other
    // console user's request, not just this one's.
    if (!Array.isArray(body?.items) || body.items.length < 1 || body.items.length > 50) {
      throw new Error("Give Multiple Items requires 1-50 items");
    }
    // Same item rule as baseContainerGiveItemRoute above.
    const items = body.items.map((item) => {
      const resolved = resolveContainerCatalogItem(config.repoRoot, item);
      const itemVolume = resolved.volume || resolveItemVolume(config.repoRoot, resolved.itemId);
      return { ...item, templateId: resolved.itemId, itemVolume };
    });
    return duneDb.giveMultipleItemsToBaseContainer(db, baseId, placeableId, { items }, config.repoRoot);
  }, { baseId, placeableId });
}

async function baseContainerFillItemRoute(req, res, path) {
  const parsed = parseBaseContainerPath(path);
  if (!parsed) return json(res, 400, { error: "Invalid base or container ID" });
  const { baseId, placeableId } = parsed;
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.container-fill-item", "FILL ITEM TO STORAGE", async (body) => {
    const resolved = resolveContainerCatalogItem(config.repoRoot, body);
    const itemVolume = resolved.volume || resolveItemVolume(config.repoRoot, resolved.itemId);
    return duneDb.fillItemToBaseContainer(db, config.repoRoot, baseId, placeableId, { ...body, templateId: resolved.itemId, itemVolume });
  }, { baseId, placeableId });
}

// Mirrors baseRefillGeneratorsRoute: no confirmation phrase (additive and
// reversible), queued instead of written immediately when the base's map is
// currently live.
async function baseRefillWaterRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  if (baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  return directDbMutation(req, res, "bases.refill-water", null, async () => {
    const target = await duneDb.baseRefillTarget(db, baseId);
    if (target.queueSupported && !target.writeSafeNow) {
      const entry = duneDb.queueWaterRefill(config.repoRoot, {
        baseId,
        map: target.map,
        partitionId: target.partitionId
      });
      return { ok: true, queued: true, ...entry };
    }
    return duneDb.refillBaseWater(db, baseId);
  }, { baseId });
}

async function baseCancelQueuedWaterRefillRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  return directDbMutation(req, res, "bases.cancel-queued-water-refill", null,
    () => duneDb.cancelQueuedWaterRefill(config.repoRoot, baseId), { baseId });
}

// Mirrors pendingGeneratorRefillsRoute.
async function pendingWaterRefillsRoute(res) {
  const entries = duneDb.listQueuedWaterRefills(config.repoRoot);
  const pending = entries.filter((entry) => !entry.vehicleId);
  const targets = entries.length
    ? await duneDb.partitionRestartTargets(db).catch(() => new Map())
    : new Map();
  const byTarget = new Map();
  for (const entry of entries) {
    const map = entry.map || "Unknown";
    const key = `${map}|${entry.partitionId}`;
    const target = targets.get(entry.partitionId);
    const group = byTarget.get(key) || {
      map,
      partitionId: entry.partitionId,
      partitionMap: target?.map || "",
      dimensionIndex: target?.dimensionIndex ?? 0,
      count: 0
    };
    group.count += 1;
    byTarget.set(key, group);
  }
  return json(res, 200, {
    supported: true,
    total: entries.length,
    pending,
    byTarget: [...byTarget.values()].sort((a, b) => a.map.localeCompare(b.map) || a.partitionId - b.partitionId)
  });
}

// Mirrors basesAutoRefillStateRoute, gated on supportsWaterRefillQueue rather
// than supportsGeneratorRefillQueue -- water refill needs none of the
// item-insert columns the generator capability check requires.
async function basesAutoRefillWaterStateRoute(res) {
  const supported = await duneDb.supportsWaterRefillQueue(db).catch(() => false);
  return json(res, 200, { supported, ...autoRefillWaterPublicState(config.repoRoot) });
}

// Mirrors baseAutoRefillToggleRoute.
async function baseAutoRefillWaterToggleRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isFinite(baseId) || baseId < 1) return json(res, 400, { error: "Invalid base ID" });
  const body = await readJson(req);
  if (typeof body.enabled !== "boolean") {
    return json(res, 400, { error: "Auto-refill enabled must be true or false." });
  }
  // Only enabling is blocked -- see baseAutoRefillToggleRoute.
  if (body.enabled && baseDeletePending(baseId)) return json(res, 409, { error: BASE_DELETE_PENDING_MESSAGE });
  if (body.enabled && await baseBackedUp(baseId)) return json(res, 409, { error: BASE_BACKED_UP_MESSAGE });
  if (body.enabled && !(await duneDb.supportsWaterRefillQueue(db).catch(() => false))) {
    return json(res, 501, {
      error: "Auto-refill needs the pending water-refill queue, which requires dune.world_partition on this database.",
      [PUBLIC_ERROR]: true
    });
  }
  try {
    const result = setBaseAutoRefillWater(config.repoRoot, baseId, body.enabled);
    audit(config, req, "bases.auto-refill-water", { baseId, enabled: result.enabled, total: result.total });
    if (!result.newlyEnabled) return json(res, 200, result);

    try {
      const initialCheck = await autoRefillWaterScheduler.scanNow(baseId);
      return json(res, 200, { ...result, initialCheck });
    } catch (error) {
      // Enrollment was saved successfully. Report the failed first check
      // separately so the UI does not falsely switch the toggle back off; the
      // normal daily scheduler remains armed and will retry it.
      return json(res, 200, {
        ...result,
        initialCheck: {
          status: "fail",
          detail: redact(error?.message || "Unexpected error."),
          checked: 0,
          queued: 0,
          failures: 1
        }
      });
    }
  } catch (error) {
    return json(res, 400, { ok: false, error: redact(error?.message || "Unexpected error.") });
  }
}

async function blueprintBulkExportRoute(req, res) {
  try {
    const body = await readJson(req);
    const ids = [...new Set((Array.isArray(body.ids) ? body.ids : []).map(Number))];
    if (!ids.length || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) return json(res, 400, { error: "Select at least one valid blueprint to export." });
    if (ids.length > 500) return json(res, 400, { error: "A maximum of 500 blueprints can be exported at once." });

    const usedNames = new Set();
    const entries = [];
    for (const id of ids) {
      const data = await exportBlueprint(db, id);
      const baseName = sanitizeFilename(data.name || `blueprint_${id}`, `blueprint_${id}`).replace(/\.json$/i, "") || `blueprint_${id}`;
      let filename = `${baseName}.json`;
      let suffix = 2;
      while (usedNames.has(filename.toLowerCase())) filename = `${baseName}_${suffix++}.json`;
      usedNames.add(filename.toLowerCase());
      entries.push({ name: filename, content: Buffer.from(`${JSON.stringify(bodyForHostView(req.authSession, data), null, 2)}\n`, "utf8") });
    }

    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/T/, "-").slice(0, 15);
    const archive = createZipArchive(entries);
    res.writeHead(200, withSecurityHeaders({
      "content-type": "application/zip",
      "content-length": String(archive.length),
      "content-disposition": `attachment; filename="blueprints-${stamp}.zip"`
    }));
    // host-view: scrubbed (entries built with bodyForHostView above)
    res.end(archive);
  } catch (error) {
    const status = error.unsupported ? 501 : 500;
    return json(res, status, { ok: false, error: redact(error?.message || "Unexpected error."), ...publicMark(error) });
  }
}

async function blueprintImportRoute(req, res) {
  try {
    const { fields, files } = await readMultipartForm(req, 32 << 20);
    const playerIdStr = String(fields.player_id || "");
    const playerPawnId = Number(playerIdStr);
    if (!Number.isFinite(playerPawnId) || playerPawnId < 1) return json(res, 400, { error: "Invalid player_id" });
    const fileEntry = Array.isArray(files) ? files.find((f) => f.fieldName === "file" && f.fileName) : files;
    if (!fileEntry) return json(res, 400, { error: "Blueprint file required" });
    const fileContent = typeof fileEntry.content !== "undefined" ? fileEntry.content : (typeof fileEntry === "string" ? fileEntry : fileEntry.toString("utf-8"));
    let blueprintFile;
    try {
      blueprintFile = JSON.parse(fileContent);
    } catch {
      return json(res, 400, { error: "Invalid blueprint JSON" });
    }
    const hasInstances = Array.isArray(blueprintFile.instances) && blueprintFile.instances.length > 0;
    const hasPlaceables = Array.isArray(blueprintFile.placeables) && blueprintFile.placeables.length > 0;
    const hasPentashields = Array.isArray(blueprintFile.pentashields) && blueprintFile.pentashields.length > 0;
    if (!hasInstances && !hasPlaceables && !hasPentashields) {
      return json(res, 400, { error: "Blueprint has no instances, placeables, or pentashields" });
    }
    const result = await importBlueprint(db, playerPawnId, blueprintFile, fileEntry.fileName || "");
    audit(config, req, "blueprints.import", { playerPawnId, result });
    return json(res, 200, result);
  } catch (error) {
    if (error.unsupported) return json(res, 501, { supported: false, error: redact(error?.message || "Unexpected error."), ...publicMark(error) });
    return json(res, 500, { ok: false, error: redact(error?.message || "Unexpected error.") });
  }
}

// Base backups: the game's own "pick up base" backups (see baseBackups.js).
function baseBackupErrorResponse(res, error) {
  const { status, body } = baseBackupHttpError(error);
  return json(res, status, body);
}

async function baseBackupListRoute(res, url) {
  try {
    return json(res, 200, await listBaseBackups(db, { playerId: url.searchParams.get("playerId") || "" }));
  } catch (error) {
    return baseBackupErrorResponse(res, error);
  }
}

function attachmentName(value) {
  return String(value || "").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);
}

// Sends a base backup file. `exporter(versionInfo)` returns { text, summary }.
// Rate limited (each export is a ~20-statement snapshot that holds a pool
// connection for a second or two) and audited: the file carries every item
// stored in the base.
async function sendBaseBackupFile(req, res, exporter, suffix, auditDetail) {
  if (!applyMutationRateLimit(req, res, "base-backups.export")) return;
  try {
    const { text, summary } = await exporter({
      gameBuild: readGameBuild(config.repoRoot),
      steamBuildId: await readSteamBuildId({ repoRoot: config.repoRoot }),
      consoleVersion: config.version,
      consoleBuildId: publicConfig(config).buildId
    });
    const stem = [attachmentName(summary.ownerName), attachmentName(summary.name)].filter(Boolean).join("_") || "base";
    audit(config, req, "base-backups.export", { ...auditDetail, name: summary.name, ownerName: summary.ownerName, result: "ok" });
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${stem}_base-backup_${suffix}.json"`
    });
    // host-view: verbatim (base backup file; must restore as exported; exact grant required)
    return res.end(text);
  } catch (error) {
    audit(config, req, "base-backups.export", { ...auditDetail, result: "failed", code: error?.code || "error" });
    return baseBackupErrorResponse(res, error);
  }
}

async function baseBackupExportRoute(req, res, path) {
  const backupId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(backupId) || backupId < 1) return json(res, 400, { ok: false, code: "invalid", error: "Invalid base backup ID" });
  return sendBaseBackupFile(req, res, (versionInfo) => exportBaseBackup(db, backupId, versionInfo), backupId, { backupId });
}

// A live base (a Bases row) downloaded as a base backup file. Read-only.
async function liveBaseBackupExportRoute(req, res, path) {
  const baseId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(baseId) || baseId < 1) return json(res, 400, { ok: false, code: "invalid", error: "Invalid base ID" });
  return sendBaseBackupFile(req, res, (versionInfo) => exportLiveBase(db, baseId, versionInfo), `live_${baseId}`, { baseId, source: "live-base" });
}

// --- Server Transfer Import (AMP or another Dune server -> this server) ---
// The source password travels in the request body only; it is never audited,
// stored or echoed back.

// A source on another host is reached through an SSH tunnel that lives only
// for this request; `connection` reports what was used (never the secret).
// Both databases are probed first, separately, so a failure names the one
// that is down (this server's own, or the AMP source) instead of a generic
// "Postgres is not running".
async function withTransferSource(body, fn) {
  const ssh = normalizeSshSettings(body?.ssh);
  const databases = { target: await probeTransferTarget(db), source: { state: "error" } };
  let tunnel = null;
  let source = null;
  try {
    let settings = null;
    if (ssh) {
      try {
        tunnel = await openSourceTunnel(ssh, {
          remotePort: Number(body?.source?.port) || null,
          knownHostsFile: join(config.generatedDir || join(config.repoRoot, "runtime/generated"), "server-transfer-known_hosts")
        });
        settings = normalizeSourceSettings({ ...(body?.source || {}), host: "127.0.0.1", port: tunnel.port });
      } catch (error) {
        if (!error?.code || !/^(ssh_failed|amp_instance_missing|amp_instance_ambiguous)$/.test(error.code)) throw error;
        databases.source = { state: error.code === "ssh_failed" ? "ssh_failed" : "amp_instance", detail: error.message };
      }
    } else {
      settings = normalizeSourceSettings(body?.source || {});
    }
    if (settings) {
      source = openSourceDb(settings);
      databases.source = await probeTransferSource(source);
    }
    if (databases.target.state !== "ok" || databases.source.state !== "ok") throw databasesUnavailable(databases);
    const connection = ssh
      ? { mode: "ssh", sshHost: ssh.host, sshUser: ssh.user, ampInstance: tunnel.instance, databasePort: tunnel.remotePort }
      : { mode: "direct", host: settings.host, databasePort: settings.port };
    const result = await fn(source);
    return { ...result, connection, databases };
  } finally {
    await source?.close().catch(() => {});
    tunnel?.close();
  }
}

async function serverTransferAnalyzeRoute(req, res) {
  if (!applyMutationRateLimit(req, res, "backups.transfer.analyze")) return;
  try {
    const body = await readJson(req);
    const result = await withTransferSource(body, (source) => analyzeServerTransfer(source, db));
    audit(config, req, "backups.transfer.analyze", { connection: result.connection, summary: result.summary });
    return json(res, 200, result);
  } catch (error) {
    return baseBackupErrorResponse(res, error);
  }
}

async function serverTransferApplyRoute(req, res) {
  if (!applyMutationRateLimit(req, res, "backups.transfer.apply")) return;
  let plan = null;
  try {
    const body = await readJson(req);
    plan = normalizePlan(body?.plan || {});
    if (config.mockMode) return json(res, 200, { ok: true, mock: true, dryRun: plan.dryRun, players: [], bases: [], warnings: [] });
    const gameBuild = readGameBuild(config.repoRoot);
    let backupCreated = false;
    const result = await withTransferSource(body, (source) => applyServerTransfer(source, db, plan, {
      allowVersionMismatch: body?.allowVersionMismatch === true,
      recordActivity: true,
      serverBuild: gameBuild,
      versionInfo: { gameBuild, consoleVersion: config.version },
      // Only once the plan has been validated and the source read.
      beforeWrite: async () => {
        await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "server-transfer" } });
        backupCreated = true;
      }
    }));
    audit(config, req, "backups.transfer.apply", {
      dryRun: plan.dryRun,
      connection: result.connection,
      backupCreated,
      players: result.players.map((p) => ({ fls: p.fls, action: p.action })),
      bases: result.bases.map((b) => ({ totemId: b.totemId, placement: b.placement, owner: b.owner })),
      result: "ok"
    });
    return json(res, 200, { ...result, backupCreated });
  } catch (error) {
    audit(config, req, "backups.transfer.apply", {
      dryRun: plan ? plan.dryRun : null,
      result: "failed",
      code: error?.code || null,
      error: redact(error?.message || "").slice(0, 1000)
    });
    return baseBackupErrorResponse(res, error);
  }
}

async function baseBackupImportRoute(req, res) {
  let playerPawnId = null;
  try {
    const { fields, files } = await readMultipartForm(req, 32 << 20);
    playerPawnId = Number(String(fields.player_id || ""));
    if (!Number.isInteger(playerPawnId) || playerPawnId < 1) return json(res, 400, { ok: false, code: "invalid", error: "Invalid player_id" });
    const fileEntry = Array.isArray(files) ? files.find((f) => f.fieldName === "file" && f.fileName) : files;
    if (!fileEntry?.content) return json(res, 400, { ok: false, code: "invalid", error: "Base backup file required" });
    const allowVersionMismatch = ["1", "true", "yes"].includes(String(fields.allow_version_mismatch || "").toLowerCase());
    const result = await importBaseBackup(db, playerPawnId, fileEntry.content, {
      allowVersionMismatch,
      serverBuild: readGameBuild(config.repoRoot)
    });
    audit(config, req, "base-backups.import", { playerPawnId, fileName: String(fileEntry.fileName || "").slice(0, 200), result });
    return json(res, 200, result);
  } catch (error) {
    // A file that fails validation never reached the database; everything
    // else (timeouts, version refusals, database errors) is worth a trail.
    if (!(error instanceof BaseBackupError && error.code === "invalid_file")) {
      audit(config, req, "base-backups.import", {
        playerPawnId,
        result: error?.code === "timeout" ? "timeout" : "failed",
        code: error?.code || null,
        step: error?.details?.step || null,
        // Game-function errors can echo a whole row of the uploaded file.
        error: redact(error?.message || "").slice(0, 1000)
      });
    }
    return baseBackupErrorResponse(res, error);
  }
}

// Reassign and/or rename a picked-up base. Not directDbMutation: that wrapper
// turns every failure into a 400, and the UI needs 404 (redeployed meanwhile)
// and 409 (owner online) to say what happened.
async function baseBackupUpdateRoute(req, res, path) {
  const backupId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(backupId) || backupId < 1) return json(res, 400, { ok: false, code: "invalid", error: "Invalid base backup ID" });
  const body = await readJson(req);
  if (!applyMutationRateLimit(req, res, "base-backups.edit")) return;
  const change = { ownerPlayerId: body.ownerPlayerId, name: body.name, map: body.map };
  try {
    const result = await updateBaseBackup(db, backupId, change);
    audit(config, req, "base-backups.edit", { backupId, result });
    return json(res, 200, result);
  } catch (error) {
    if (!(error instanceof BaseBackupError && ["invalid_name", "invalid_map", "no_change"].includes(error.code))) {
      audit(config, req, "base-backups.edit", {
        backupId,
        requested: {
          ownerPlayerId: change.ownerPlayerId ?? null,
          name: change.name == null ? null : String(change.name).slice(0, 200),
          map: change.map == null ? null : String(change.map).slice(0, 64)
        },
        result: error?.code === "timeout" ? "timeout" : "failed",
        code: error?.code || null,
        error: redact(error?.message || "").slice(0, 1000)
      });
    }
    return baseBackupErrorResponse(res, error);
  }
}

// Permanently delete a picked-up base and everything stored in it. Same bar as
// deleting a live base: a confirmation phrase, and a mandatory full-database
// safety backup before any delete SQL runs -- if the backup fails, nothing is
// deleted.
async function baseBackupDeleteRoute(req, res, path) {
  const backupId = Number(decodeURIComponent(path.split("/")[3]));
  if (!Number.isInteger(backupId) || backupId < 1) return json(res, 400, { ok: false, code: "invalid", error: "Invalid base backup ID" });
  const body = await readJson(req);
  if (body.confirmation !== "DELETE BACKUP") {
    return json(res, 400, { ok: false, code: "confirmation_required", error: "Confirmation phrase required: DELETE BACKUP" });
  }
  if (!applyMutationRateLimit(req, res, "base-backups.delete")) return;
  if (config.mockMode) return json(res, 200, { ok: true, mock: true, backupId });
  try {
    // Fail fast (owner online, already gone) before the slow safety backup.
    await checkBaseBackupDeletable(db, backupId);
    await runDune(config, buildDuneArgs("backupCreate"), { env: { DB_BACKUP_ORIGIN: "base-backup-delete" } });
    const result = await deleteBaseBackup(db, backupId);
    audit(config, req, "base-backups.delete", { backupId, backupCreated: true, result });
    return json(res, 200, { ...result, backupCreated: true });
  } catch (error) {
    audit(config, req, "base-backups.delete", {
      backupId,
      result: error?.code === "timeout" ? "timeout" : "failed",
      code: error?.code || null,
      error: redact(error?.message || "").slice(0, 1000)
    });
    return baseBackupErrorResponse(res, error);
  }
}

async function communityBlueprintListRoute(res, url) {
  try {
    const result = await listCommunityBlueprints({
      q: url.searchParams.get("q") || "",
      set: url.searchParams.get("set") || "",
      sort: url.searchParams.get("sort") || "newest",
      limit: url.searchParams.get("limit") || 20,
      offset: url.searchParams.get("offset") || 0
    });
    return json(res, 200, result);
  } catch (error) {
    return json(res, Number(error?.statusCode) || 502, { error: redact(error?.message || "The Blueprint catalog could not be reached."), ...publicMark(error) });
  }
}

async function communityBlueprintPreviewRoute(res, path) {
  const id = decodeURIComponent(path.split("/")[4] || "");
  try {
    const preview = await getCommunityBlueprintPreview(id);
    res.writeHead(200, withSecurityHeaders({
      "cache-control": "private, max-age=300",
      "content-length": String(preview.bytes.length),
      "content-type": preview.contentType,
      "x-content-type-options": "nosniff"
    }));
    // host-view: public (preview image bytes)
    return res.end(preview.bytes);
  } catch (error) {
    return json(res, Number(error?.statusCode) || 502, { error: redact(error?.message || "The Blueprint preview could not be loaded."), ...publicMark(error) });
  }
}

async function communityBlueprintInstallRoute(req, res, path) {
  const id = decodeURIComponent(path.split("/")[4] || "");
  try {
    const body = await readJson(req);
    const playerPawnId = Number(body.playerId);
    if (!Number.isSafeInteger(playerPawnId) || playerPawnId < 1) return json(res, 400, { error: "Invalid player ID." });
    const source = await getCommunityBlueprint(id);
    const result = await importBlueprint(db, playerPawnId, source.blueprint, `${source.summary?.title || "Community Blueprint"}.json`);
    audit(config, req, "blueprints.community-install", {
      communityBlueprintId: id,
      communityBlueprintVersion: source.summary?.version || null,
      playerPawnId,
      result
    });
    return json(res, 200, { ...result, source: source.summary });
  } catch (error) {
    if (error?.unsupported) return json(res, 501, { supported: false, error: redact(error?.message || "Blueprint import is unavailable."), ...publicMark(error) });
    return json(res, Number(error?.statusCode) || 500, { error: redact(error?.message || "The community Blueprint could not be installed."), ...publicMark(error) });
  }
}

function sanitizeFilename(s, fallback = "export") {
  return String(s).replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, "_").trim() || fallback;
}

async function blueprintsDeleteRoute(req, res, path) {
  const match = path.match(/^\/api\/blueprints\/([^/]+)$/);
  const id = Number(match[1]);
  if (!Number.isFinite(id) || id < 1) return json(res, 400, { ok: false, error: "Invalid blueprint ID" });
  try {
    const result = await deleteBlueprint(db, id);
    audit(config, req, "blueprints.delete", { blueprintId: id, result });
    return json(res, result.ok ? 200 : 404, result);
  } catch (error) {
    if (error.unsupported) return json(res, 501, { supported: false, error: redact(error?.message || "Unexpected error."), ...publicMark(error) });
    return json(res, 500, { ok: false, error: redact(error?.message || "Unexpected error.") });
  }
}

// The machine-readable code of a conflict error (for example research_locked_by_game), or nothing for any other error.
function conflictCode(error) {
  return error?.conflict && error.code ? { code: String(error.code) } : {};
}

async function directDbMutation(req, res, action, phrase, fn, meta = {}) {
  const body = await readJson(req);
  if (phrase && body.confirmation !== phrase) {
    return json(res, 400, { error: `Confirmation phrase required: ${phrase}` });
  }
  if (!applyMutationRateLimit(req, res, action)) return;
  try {
    const result = config.mockMode ? { ok: true, mock: true } : await fn(body);
    audit(config, req, action, { ...meta, supported: true, result });
    // Every caller before base deletion leaves result.backupCreated unset, so
    // this defaults to false exactly as it did when the field was hardcoded.
    return json(res, 200, { supported: true, backupCreated: Boolean(result?.backupCreated), result });
  } catch (error) {
    // A refusal because the game keeps the entry locked is a conflict with the game's own state (409 with a machine-readable
    // code), not a malformed request (400).
    const status = error.unsupported ? 501 : error.conflict ? 409 : 400;
    audit(config, req, action, { ...meta, supported: false, error: redact(error?.message || "Unexpected error."), ...conflictCode(error) });
    // A refusal that says the state could not be read (the base delete's re-check) answers 503, as the check before that route does.
    return json(res, error.httpStatus === 503 ? 503 : status, { supported: false, error: redact(error?.message || "Unexpected error."), reason: redact(error?.message || "Unexpected error."), ...conflictCode(error), ...publicMark(error) });
  }
}

async function giveItemsRoute(req, res, path) {
  return handleGiveItems({
    readJson,
    applyMutationRateLimit,
    resolvePlayerGrantTarget,
    task,
    json,
    audit: (name, data) => audit(config, req, name, data),
    recordAdminHistory: (entry) => recordAdminHistory(config, entry),
    redact,
    grantContext: grantContext(),
    grant: grantPlayerItem,
    errorText: (error) => errorTextForViewer(req.authSession, error)
  }, req, res, path);
}

async function giveSingleItemRoute(req, res, path, operation) {
  const body = await readJson(req);
  const playerId = decodeURIComponent(path.split("/")[3]);
  if (!applyMutationRateLimit(req, res, operation === "adminGiveItemId" ? "players.give-item-id" : "players.give-item")) return;
  let target;
  try {
    target = await resolvePlayerGrantTarget(playerId);
  } catch (error) {
    return json(res, error?.statusCode || 400, { ok: false, error: redact(error?.message || "Unexpected error.") });
  }
  if (body.quality === undefined && body.grade === undefined) {
    const resolved = operation === "adminGiveItemId"
      ? resolveCatalogItem(config.repoRoot, { itemId: body.itemId })
      : resolveCatalogItem(config.repoRoot, { itemName: body.itemName });
    if (!itemRequiresDatabaseGrant(resolved) && !(body.augments && body.augments.length > 0)) {
      if (!config.mockMode) {
        try {
          await duneDb.checkPlayerGrantCapacity(db, target.actorId, [{ templateId: resolved.itemId || body.itemName, quantity: body.quantity ?? 1 }]);
        } catch (error) {
          return json(res, 400, { ok: false, error: redact(error.message) });
        }
      }
      return task(req, res, "admin", operation, { ...body, playerId });
    }
  }
  const item = operation === "adminGiveItemId"
    ? { itemId: body.itemId, quantity: body.quantity, quality: body.quality, grade: body.grade, durability: body.durability, augments: body.augments, augmentQuality: body.augmentQuality }
    : { itemName: body.itemName, quantity: body.quantity, quality: body.quality, grade: body.grade, durability: body.durability, augments: body.augments, augmentQuality: body.augmentQuality };
  try {
    const plan = planPlayerItemGrant(grantContext(), playerId, item, target);
    if (!config.mockMode && !plan.usesDatabaseGrant) {
      await duneDb.checkPlayerGrantCapacity(db, target.actorId, [{ templateId: plan.resolved.itemId || item.itemName, quantity: plan.payload.quantity }]);
    }
    const result = await grantPlayerItem(playerId, item, target, plan);
    audit(config, req, operation === "adminGiveItemId" ? "players.give-item-id" : "players.give-item", { playerId, ok: result.ok, result });
    return json(res, result.ok ? 200 : 207, result);
  } catch (error) {
    audit(config, req, operation === "adminGiveItemId" ? "players.give-item-id" : "players.give-item", { playerId, ok: false, error: redact(error?.message || "Unexpected error.") });
    return json(res, 400, { ok: false, error: redact(error?.message || "Unexpected error.") });
  }
}

async function buildingUnlocksRoute(req, res, path) {
  const playerId = decodeURIComponent(path.split("/")[3]);
  if (!(await requireOwnPlayerAccess(req, res, playerId))) return;
  return dbJson(res, async () => {
    const state = await duneDb.playerBuildingUnlockState(db, playerId);
    const supported = Boolean(state.capabilities?.buildingUnlockOwnership);
    return {
      capabilities: state.capabilities,
      rows: listBuildingUnlockItems(config.repoRoot).map((item) => ({
        ...item,
        status: buildingUnlockStatusOf(item, { ...state, supported })
      }))
    };
  });
}

async function buildingUnlockGrantRoute(req, res, path) {
  const playerId = decodeURIComponent(path.split("/")[3]);
  const body = await readJson(req);
  if (body.confirmation !== "GRANT BUILDING UNLOCK") return json(res, 400, { error: "Confirmation phrase mismatch" });
  if (!applyMutationRateLimit(req, res, "players.building-unlocks.grant")) return;

  try {
    const resolved = resolveCatalogItem(config.repoRoot, { itemId: body.itemId });
    if (!isBuildingUnlockItem(resolved)) throw new Error("Select a verified entry from the Building Sets catalog.");
    const target = await resolvePlayerGrantTarget(playerId);
    if (!config.mockMode && !target.actorId) throw new Error("A database actor ID is required to verify building-set ownership.");

    if (target.actorId) {
      // The game's lock on the matching research entry holds for this grant too (see duneDb/researchLock.js).
      await duneDb.assertResearchUnlockNotGameLocked(db, target.actorId, resolved.catalogId || resolved.itemId);
      const state = await duneDb.playerBuildingUnlockState(db, target.actorId);
      if (!state.capabilities?.buildingUnlockOwnership) {
        throw new Error("This game database cannot verify building-set ownership, so the grant was not attempted.");
      }
      const status = buildingUnlockStatusOf(resolved, {
        ...state,
        supported: true
      });
      if (status === "Owned" || status === "Pending") {
        const ownershipVerified = status === "Owned" && !resolved.entitlementControlled;
        audit(config, req, "players.building-unlocks.grant", { playerId, itemId: resolved.itemId, status, ownershipVerified, ok: true, noOp: true });
        return json(res, 200, { ok: true, status, ownershipVerified, alreadyOwned: status === "Owned", alreadyPending: status === "Pending", item: resolved });
      }
    }

    const result = await grantPlayerItem(playerId, { itemId: resolved.itemId, quantity: 1 }, target);
    const status = result.ok ? (target.online ? "Delivered" : "Pending") : "Available";
    const ownershipVerified = false;
    audit(config, req, "players.building-unlocks.grant", { playerId, itemId: resolved.itemId, status, deliveryVerified: result.ok, ownershipVerified, ok: result.ok });
    return json(res, result.ok ? 200 : 207, { ok: result.ok, status, deliveryVerified: result.ok, ownershipVerified, item: resolved, result });
  } catch (error) {
    audit(config, req, "players.building-unlocks.grant", { playerId, itemId: body.itemId, ok: false, error: redact(error?.message || "Unexpected error."), ...conflictCode(error) });
    return json(res, error.conflict ? 409 : 400, { ok: false, error: redact(error?.message || "Unexpected error."), ...conflictCode(error) });
  }
}

// GET /api/{players,vehicles,bases}/{id}/appearance.
// Read-only. The contract (status codes, headers):
// 200 with per-section capabilities; 400 malformed id; 404 unknown id or an id of
// another kind; 503 + retry-after when the database is slow or restoring; 500
// with a fixed message otherwise (never database text, never "unsupported").
// Unlike dbJson it never turns a query failure into a capability answer.
const APPEARANCE_HEADERS = { "cache-control": "private, no-store" };
async function appearanceRoute(req, res, path, kind) {
  try {
    let raw;
    try { raw = decodeURIComponent(path.split("/")[3]); } catch { raw = ""; }
    // A player-tier session reads only its own character, as on the sibling
    // player routes. (The tier's allowlist in playerScope.js does not list
    // appearance, so this is a second line behind it.)
    if (kind === "player" && !(await requireOwnPlayerAccess(req, res, raw))) return;
    // The id is checked before the gate, so a malformed one is answered 400 even
    // when the gate is busy. The base reader takes its own place in the gate,
    // and only for a read that is not cached or already running.
    const id = parseEntityId(raw, kind === "player" ? "player id" : kind === "vehicle" ? "vehicle id" : "base id");
    const body = kind === "base" ? await readBaseAppearance(db, id)
      : await runAppearanceGated(() => kind === "player" ? playerAppearance(db, id) : vehicleAppearance(db, id));
    return json(res, 200, body, APPEARANCE_HEADERS);
  } catch (error) {
    if (error instanceof AppearanceError) {
      const headers = error.retryAfter ? { ...APPEARANCE_HEADERS, "retry-after": String(error.retryAfter) } : APPEARANCE_HEADERS;
      if (error.retryAfter) appearanceWarnOnce("busy");
      return json(res, error.statusCode, { error: error.message }, headers);
    }
    if (isStatementTimeout(error)) {
      appearanceWarnOnce("timeout");
      return json(res, 503, { error: "The database did not answer in time. Try again shortly." }, { ...APPEARANCE_HEADERS, "retry-after": "5" });
    }
    if (isDatabaseUnavailable(error) || isPostgresUnavailableError(error, String(error?.message || ""))) {
      appearanceWarnOnce("database");
      return json(res, 503, { error: "The database is not available right now. Try again shortly." }, { ...APPEARANCE_HEADERS, "retry-after": "10" });
    }
    console.error("appearance read failed: " + redact(error?.message || "unknown error"));
    return json(res, 500, { error: "The appearance data could not be read." }, APPEARANCE_HEADERS);
  }
}

// GET /api/players/{playerId}/customizations. 400 only for a malformed id; an unknown player is 404 and a database or
// server fault is 503 or 5xx, the way the sibling player routes answer (dbJson).
async function customizationGrantsRoute(req, res, path) {
  let playerId;
  try {
    playerId = decodeURIComponent(path.split("/")[3]);
  } catch {
    return json(res, 400, { error: "Invalid player id." });
  }
  if (!/^[1-9]\d{0,15}$/.test(playerId) || !Number.isSafeInteger(Number(playerId))) {
    return json(res, 400, { error: "Invalid player id." });
  }
  if (!(await requireOwnPlayerAccess(req, res, playerId))) return;
  return dbJson(res, () => customizationsListAnswer(() => duneDb.playerCustomizationGrantState(db, playerId), config.repoRoot));
}

async function customizationGrantRoute(req, res, path) {
  const playerId = decodeURIComponent(path.split("/")[3]);
  const body = await readJson(req);
  if (body.confirmation !== "GRANT CUSTOMIZATIONS") return json(res, 400, { error: "Confirmation phrase mismatch" });
  if (!applyMutationRateLimit(req, res, "players.customizations.grant")) return;

  try {
    const catalog = listCustomizationGrantItems(config.repoRoot);
    let selected;
    if (body.itemId) {
      // Resolve only against this build's grantable cosmetics, including
      // tokens that intentionally have no general Give Item entry.
      const item = catalog.find((entry) => entry.itemId === body.itemId);
      if (!item || !isCustomizationGrantItem(item)) throw new Error("Select a verified entry from the Customizations catalog.");
      selected = [item];
    } else if (body.groupId === "all") {
      selected = catalog;
    } else if (body.groupId) {
      selected = catalog.filter((item) => item.groupId === body.groupId);
      if (!selected.length) throw new Error("Select a verified customization group.");
    } else {
      throw new Error("Select a verified customization group.");
    }
    if (selected.length === 0) throw new Error("The selected customization group is empty.");

    const target = await resolvePlayerGrantTarget(playerId);
    const grantState = target.actorId ? await duneDb.playerCustomizationGrantState(db, target.actorId) : null;
    // planCustomizationGrant decides, per item, whether to unlock it directly, skip it (a waiting token, or Unlocked in a group grant) or deliver a token.
    const { state, steps } = planCustomizationGrant(selected, grantState, body, config.repoRoot);
    const results = [];
    for (const { item, action, result: skippedResult } of steps) {
      if (action === "unlock") {
        try {
          const result = await duneDb.unlockPlayerCustomization(db, target.actorId, { itemId: item.itemId });
          results.push({ itemId: item.itemId, name: item.name, groupId: item.groupId,
            ok: true, status: "Unlocked", unlocked: !result.alreadyUnlocked,
            skipped: result.alreadyUnlocked, ownershipVerified: true });
        } catch (error) {
          results.push({ itemId: item.itemId, name: item.name, groupId: item.groupId,
            ok: false, status: customizationGrantStatus(item.itemId, state), error: errorTextForViewer(req.authSession, error) });
        }
        continue;
      }
      if (action === "skip") {
        results.push(skippedResult);
        continue;
      }
      try {
        const result = await grantPlayerItem(playerId, { itemId: item.itemId, quantity: 1 }, target);
        const outcome = customizationGrantOutcome(result);
        results.push({
          itemId: item.itemId,
          name: item.name,
          groupId: item.groupId,
          ...outcome,
          status: outcome.ok ? (target.online ? "Delivered" : "Pending") : "Available",
          warning: item.entitlementControlled
            ? `${outcome.inventoryVerified ? "Inventory delivery was verified" : "Dune accepted the delivery request"}, but persistent ownership requires the player's Funcom/Steam entitlement and cannot be verified by the Console.`
            : outcome.deliveryRequested
              ? "Dune accepted the delivery request, but cosmetic ownership cannot be verified because customization tokens may be consumed immediately."
              : result.warning,
          result
        });
      } catch (error) {
        results.push({ itemId: item.itemId, name: item.name, groupId: item.groupId, ok: false, status: "Available", error: errorTextForViewer(req.authSession, error) });
      }
    }
    const { ok, granted, requested, skipped, failed } = summarizeCustomizationGrantResults(results);
    const unlocked = results.filter((result) => result.unlocked).length;
    const delivered = granted - unlocked;
    audit(config, req, "players.customizations.grant", { playerId, itemId: body.itemId || null, groupId: body.groupId || null, delivered, unlocked, requested, skipped, failed, ok, results });
    return json(res, ok ? 200 : 207, { ok, delivered, unlocked, granted, requested, skipped, failed, ownershipVerified: false, results });
  } catch (error) {
    audit(config, req, "players.customizations.grant", { playerId, itemId: body.itemId || null, groupId: body.groupId || null, ok: false, error: redact(error?.message || "Unexpected error.") });
    return json(res, 400, { ok: false, error: redact(error?.message || "Unexpected error.") });
  }
}

function grantContext() {
  return { db, repoRoot: config.repoRoot, mockMode: config.mockMode };
}

async function grantPlayerItem(playerId, item, target, plan = planPlayerItemGrant(grantContext(), playerId, item, target)) {
  const { resolved, operation, rankedSchematic, usesDatabaseGrant, databaseGrade, payload } = plan;
  const gradeNotice = plan.gradeIgnored ? { gradeIgnored: plan.gradeIgnored, gradeNote: "This item takes no grade. Grade " + plan.gradeIgnored + " was ignored." } : {};
  const liveAugmentRefreshWarning = "Augments were written to the database. If the player was online, the weapon may need a relog before the augment slots appear in-game.";
  if (usesDatabaseGrant) {
    const result = config.mockMode
      ? { ok: true, inserted: { template_id: resolved.itemId || payload.itemName, stack_size: payload.quantity, quality_level: databaseGrade } }
      : await duneDb.giveItemToPlayer(db, target.actorId, {
          templateId: resolved.itemId || "",
          itemName: payload.itemName,
          quantity: payload.quantity,
          quality: databaseGrade,
          augments: payload.augments,
          augmentQuality: payload.augmentQuality
        }, plan.transaction);
    return {
      ok: true,
      ...gradeNotice,
      operation: "dbGiveItemToPlayer",
      item: { ...payload, quality: databaseGrade },
      result,
      warning: result?.requiresRelog
        ? (rankedSchematic
            ? "The ranked schematic was written to the database. The player must relog before it appears with the selected grade."
            : (payload.augments.length > 0 ? liveAugmentRefreshWarning : "The item was written to the database. The player must relog before it appears correctly."))
        : undefined
    };
  }
  const command = buildDuneArgs(operation, payload);
  if (config.mockMode) return { ok: true, operation, command, ...gradeNotice };
  const result = await runDune(config, command);
  const warning = liveItemGrantWarning(result);
  return {
    ok: liveItemGrantOk(result),
    ...gradeNotice,
    published: liveItemGrantPublished(result),
    operation,
    item: payload,
    stdout: result.stdout,
    stderr: result.stderr,
    exitCode: result.code,
    warning: warning || undefined
  };
}

async function augmentNewestPlayerItemWithRetry(actorId, templateId, options) {
  let lastError = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      const result = await duneDb.augmentNewestPlayerItem(db, actorId, templateId, options);
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 650));
      const state = await duneDb.playerItemAugmentState(db, actorId, result.itemId, options.augments || []);
      if (state.ok) return { ...result, verified: true };
      lastError = new Error(`${templateId} augment patch was overwritten or incomplete; retrying`);
    } catch (error) {
      lastError = error;
      if (!/new inventory row was not found/i.test(String(error?.message || "Unexpected error."))) throw error;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }
  throw lastError;
}


async function broadcastRoute(req, res) {
  const body = await readJson(req);
  const message = body.body ?? body.message;
  try {
    const command = buildBroadcastCommand({ ...body, message });
    const result = config.mockMode ? { code: 0, stdout: "mock broadcast\n", stderr: "", args: [] } : await publishServerCommand(config, command, "web-broadcast");
    audit(config, req, "admin.broadcast", { supported: true, command });
    recordAdminHistory(config, { command: "web-broadcast", target: "all", friendly: body.title || "Broadcast", path: "rmq:heartbeats/notifications", result: "published", message });
    return json(res, 200, { supported: true, ok: true, stdout: result.stdout, stderr: result.stderr, note: "Broadcast was published to RabbitMQ." });
  } catch (error) {
    audit(config, req, "admin.broadcast", { supported: false, error: redact(error?.message || "Unexpected error.") });
    recordAdminHistory(config, { command: "web-broadcast", target: "all", friendly: body.title || "Broadcast", path: "rmq:heartbeats/notifications", result: "blocked", message });
    const shown = errorTextForViewer(req.authSession, error);
    return json(res, 400, { supported: false, error: shown, reason: shown });
  }
}

async function mapChatRoute(req, res) {
  const body = await readJson(req);
  const message = body.body ?? body.message;
  const mapName = body.mapName || body.region || "HaggaBasin";
  const dimension = body.dimension ?? 0;
  try {
    const result = await deliverMapChatMessage(mapName, dimension, message);
    const target = `${mapName}.${dimension}`;
    audit(config, req, "admin.map-chat", { supported: true, target, recipients: result.recipients });
    recordAdminHistory(config, { command: "web-map-chat", target, friendly: "Map Chat", path: "rmq:chat.map", result: "published", message });
    return json(res, 200, { supported: true, ok: true, stdout: result.stdout, stderr: result.stderr || "", note: `Map chat message was sent to ${result.recipients} online player${result.recipients === 1 ? "" : "s"}.`, recipients: result.recipients });
  } catch (error) {
    const reason = redact(String(error?.message || "Unexpected error.").replaceAll("Care Package message whisper", "Map chat"));
    audit(config, req, "admin.map-chat", { supported: false, error: reason });
    recordAdminHistory(config, { command: "web-map-chat", target: `${mapName}.${dimension}`, friendly: "Map Chat", path: "rmq:chat.map", result: "blocked", message });
    const shown = errorTextForViewer(req.authSession, error, reason);
    return json(res, 400, { supported: false, error: shown, reason: shown });
  }
}

async function deliverMapChatMessage(mapName, dimension, message) {
  const recipients = config.mockMode ? [{ queue: "mock-player_queue" }] : await mapChatRecipients(mapName, dimension);
  return deliverMapChatToRecipients(config, { mapName, dimension, message, recipients }, { db, mockMode: config.mockMode });
}

async function deliverScheduledMapMessage(schedule) {
  if (schedule.mapName !== "AllMaps") return deliverMapChatMessage(schedule.mapName, schedule.dimension, schedule.message);
  const services = await duneDb.liveMapServices(db);
  const targets = [];
  const seen = new Set();
  for (const row of services.rows || []) {
    if (!Boolean(row.alive || row.ready) || Number(row.connected_players || 0) < 1) continue;
    const mapName = mapChatRegionForServerMap(row.map);
    const dimension = Number(row.dimension_index || 0);
    const key = `${mapName}|${dimension}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ mapName, dimension });
  }
  if (!targets.length) throw new Error("No online players are currently subscribed to any map.");
  let recipients = 0;
  const output = [];
  for (const target of targets) {
    try {
      const result = await deliverMapChatMessage(target.mapName, target.dimension, schedule.message);
      recipients += result.recipients;
      if (result.stdout) output.push(result.stdout);
    } catch (error) {
      if (!/No online players/i.test(String(error?.message || ""))) throw error;
    }
  }
  if (!recipients) throw new Error("No online players are currently subscribed to any map.");
  return { code: 0, stdout: output.join("\n"), stderr: "", recipients };
}

async function scheduledMapMessagesRoute(req, res) {
  if (req.method === "GET") return json(res, 200, scheduledMapMessages.list());
  const body = await readJson(req);
  const action = String(body.action || "save").trim().toLowerCase();
  try {
    if (action === "save") {
      const schedule = scheduledMapMessages.save(body.schedule || body);
      audit(config, req, "admin.map-chat-schedule-save", { id: schedule.id, enabled: schedule.enabled, mapName: schedule.mapName, dimension: schedule.dimension, frequency: schedule.frequency, time: schedule.time, timezone: schedule.timezone });
      return json(res, 200, { ok: true, schedule, ...scheduledMapMessages.list() });
    }
    if (action === "delete") {
      const result = scheduledMapMessages.remove(body.id);
      audit(config, req, "admin.map-chat-schedule-delete", result);
      return json(res, 200, { ok: true, ...result, ...scheduledMapMessages.list() });
    }
    if (action === "run") {
      const result = await scheduledMapMessages.runNow(body.id);
      return json(res, 200, { ok: true, result, ...scheduledMapMessages.list() });
    }
    throw new Error("Scheduled message action must be save, delete, or run.");
  } catch (error) {
    const shown = errorTextForViewer(req.authSession, error);
    return json(res, 400, { error: shown, reason: shown });
  }
}

async function mapChatRecipients(mapName, dimension) {
  if (!await duneDb.tableExists(db, "player_state") || !await duneDb.tableExists(db, "accounts") || !await duneDb.tableExists(db, "world_partition")) return [];
  const playerStateColumns = await duneDb.columnsFor(db, "player_state");
  const accountColumns = await duneDb.columnsFor(db, "accounts");
  let playerStateIdentityColumn = "";
  let accountIdentityColumn = "";
  if (playerStateColumns.has("account_id") && accountColumns.has("id")) {
    playerStateIdentityColumn = "account_id";
    accountIdentityColumn = "id";
  } else if (playerStateColumns.has("character_id") && accountColumns.has("character_id")) {
    playerStateIdentityColumn = "character_id";
    accountIdentityColumn = "character_id";
  } else if (playerStateColumns.has("character_id") && accountColumns.has("id")) {
    playerStateIdentityColumn = "character_id";
    accountIdentityColumn = "id";
  }
  if (!playerStateIdentityColumn || !accountIdentityColumn || !accountColumns.has("user") || !playerStateColumns.has("server_id")) return [];
  const maps = mapChatServerMaps(mapName);
  const dim = Number(dimension || 0);
  const values = [...maps, dim];
  const mapPlaceholders = maps.map((_, index) => `$${index + 1}`).join(",");
  const onlineCondition = playerStateColumns.has("online_status") ? "coalesce(ps.online_status::text, 'Offline') <> 'Offline'" : "true";
  const result = await db.query(`
    select distinct concat(ac."user", '_queue') as queue,
           coalesce(ac."user", '') as fls_id,
           coalesce(ac.funcom_id, '') as funcom_id
    from dune.player_state ps
    join dune.accounts ac on ac.${quoteIdentifier(accountIdentityColumn)} = ps.${quoteIdentifier(playerStateIdentityColumn)}
    join dune.world_partition wp on wp.server_id = ps.server_id
    where ${onlineCondition}
      and coalesce(ac."user", '') <> ''
      and wp.map in (${mapPlaceholders})
      and coalesce(wp.dimension_index, 0) = $${maps.length + 1}
    order by queue`, values);
  return (result.rows || []).map((row) => ({
    queue: String(row.queue || "").trim(),
    flsId: String(row.fls_id || "").trim(),
    funcomId: String(row.funcom_id || "").trim()
  })).filter((row) => row.queue);
}

function mapChatServerMaps(mapName) {
  const value = String(mapName || "").trim();
  const aliases = {
    HaggaBasin: ["Survival_1"],
    Overland: ["Overmap"],
    DeepDesert: ["DeepDesert_1"],
    Arrakeen: ["SH_Arrakeen"],
    HarkoVillage: ["SH_HarkoVillage"]
  };
  return aliases[value] || [value];
}

async function shutdownBroadcastRoute(req, res) {
  const body = await readJson(req);
  if (body.confirmation !== "SHUTDOWN BROADCAST") {
    recordAdminHistory(config, { command: "web-shutdown-broadcast", target: "all", friendly: "Shutdown broadcast publish test", path: "rmq:heartbeats/notifications", result: "blocked", message: "missing confirmation" });
    return json(res, 400, { error: "Confirmation phrase required: SHUTDOWN BROADCAST" });
  }
  try {
    const command = buildShutdownBroadcastCommand(body);
    const result = config.mockMode ? { code: 0, stdout: "mock shutdown broadcast\n", stderr: "", args: [] } : await publishServerCommand(config, command, "web-shutdown-broadcast");
    audit(config, req, "admin.broadcast-shutdown", { supported: true, command });
    recordAdminHistory(config, { command: "web-shutdown-broadcast", target: "all", friendly: "Shutdown broadcast publish test", path: "rmq:heartbeats/notifications", result: "published", message: `${body.shutdownType || "Restart"} in ${body.delayMinutes || 15} minutes` });
    return json(res, 200, { supported: true, ok: true, stdout: result.stdout, stderr: result.stderr, note: "Shutdown broadcast publish succeeded, but in-game visibility is unverified." });
  } catch (error) {
    audit(config, req, "admin.broadcast-shutdown", { supported: false, error: redact(error?.message || "Unexpected error.") });
    recordAdminHistory(config, { command: "web-shutdown-broadcast", target: "all", friendly: "Shutdown broadcast publish test", path: "rmq:heartbeats/notifications", result: "blocked", message: `${body.shutdownType || "Restart"} in ${body.delayMinutes || 15} minutes` });
    const shown = errorTextForViewer(req.authSession, error);
    return json(res, 400, { supported: false, error: shown, reason: shown });
  }
}

function taskRoute(req, res, path) {
  const parts = path.split("/");
  const id = parts[4];
  const taskObj = tasks.get(id);
  if (!taskObj || !mayReadTask(req, taskObj)) return json(res, 404, { error: "Task not found" });
  if (parts[5] === "stream") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    // host-view: scrubbed
    res.write(sseFrameForViewer(req.authSession, `data: ${JSON.stringify(publicTask(taskObj))}\n\n`));
    // host-view: scrubbed
    const unsubscribe = tasks.subscribe(id, (data) => res.write(sseFrameForViewer(req.authSession, data)));
    req.on("close", unsubscribe);
    return;
  }
  return json(res, 200, { task: publicTask(taskObj) });
}

async function logsRoute(req, res, path) {
  const parts = path.split("/");
  const service = validateLogServiceName(parts[3]);
  if (parts[4] === "download") {
    try {
      const result = await readLogs(service, { timeoutMs: 30000 });
      const filename = `dune-${service}-logs.txt`.replace(/[^A-Za-z0-9._-]/g, "_");
      res.writeHead(200, {
        "content-type": "text/plain; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`
      });
      // host-view: scrubbed
      res.end(textForViewer(req.authSession, result.stdout || result.stderr || ""));
    } catch (error) {
      json(res, 500, { error: redact(error.stdout || error?.message || "Unexpected error.") });
    }
    return;
  }
  if (parts[4] === "stream") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const controller = new AbortController();
    const disconnected = () => controller.abort();
    res.once("close", disconnected);
    try {
      await readLogs(service, {
        follow: true,
        timeoutMs: 30 * 60 * 1000,
        captureOutput: false,
        signal: controller.signal,
        onLine: (line) => {
          // host-view: scrubbed
          if (!res.destroyed) res.write(`data: ${JSON.stringify({ line: textForViewer(req.authSession, line) })}\n\n`);
        }
      });
    } catch (error) {
      // host-view: scrubbed
      if (!res.destroyed) res.write(`event: error\ndata: ${JSON.stringify({ error: textForViewer(req.authSession, errorTextForViewer(req.authSession, error)) })}\n\n`);
    } finally {
      res.off("close", disconnected);
      if (!res.destroyed && !res.writableEnded) res.end();
    }
    return;
  }
  let output = "";
  try {
    await readLogs(service, {
      timeoutMs: 5000,
      onLine: (line) => { output += line; }
    });
  } catch (error) {
    if (!output) output = redact(error.stdout || error.message || "");
  }
  return json(res, 200, { operation: "logs", stdout: output, stderr: "", exitCode: 0 });
}

function readLogs(service, options) {
  // The web Logs page needs historical tail output as well as optional follow mode.
  // RedBlink's `dune logs <service>` is optimized for CLI streaming and may not
  // return historical lines before the HTTP timeout. Use docker logs here with
  // strict service/container validation in runner.js.
  return runDockerLogs(service, options);
}

async function setupState(clientIp, { includeDiscordSettings = true, session } = {}) {
  const env = existsSync(resolve(config.repoRoot, ".env"));
  const token = existsSync(resolve(config.secretsDir, "funcom-token.txt"));
  const battlegroup = existsSync(resolve(config.generatedDir, "battlegroup.env"));
  const initialized = await isInitializedStackPresent();
  return {
    config: { ...publicConfigForSession(config, session), discordSetupApplicationReady: readDiscordSetupApplication().ready },
    // The Discord sign-in settings (server, roles, owner allowlist) are settings
    // reads; setup:read alone does not include them.
    serverConfig: includeDiscordSettings
      ? readSetupConfigValues()
      : Object.fromEntries(Object.entries(readSetupConfigValues()).filter(([key]) => !/^_?discord/i.test(key))),
    publicDirectory: publicDirectorySettings(),
    serverStartup: serverStartupSettingsView(config.repoRoot),
    consoleAccess: consoleAccess.status(clientIp),
    files: {
      env,
      token,
      battlegroup,
      complete: (env && token && battlegroup) || initialized,
      initialized,
      duneScript: existsSync(config.duneScript)
    }
  };
}

// Owner setup can use newly saved credentials without changing public login.
// The version binds authorization and role selection to the same application.
function readDiscordSetupApplication() {
  const saved = readSetupConfigValues();
  const clientId = String(saved.DISCORD_OAUTH_CLIENT_ID ?? config.discordOAuthClientId ?? "").trim();
  const redirectUri = String(saved.DISCORD_OAUTH_REDIRECT_URI ?? config.discordOAuthRedirectUri ?? "").trim();
  let clientSecret = config.discordOAuthClientSecretEnvManaged ? config.discordOAuthClientSecret : "";
  if (!config.discordOAuthClientSecretEnvManaged) {
    try { clientSecret = readFileSync(discordOAuthSecretFile(), "utf8").trim(); } catch { /* Not saved yet. */ }
  }
  const ready = Boolean(clientId && clientSecret && redirectUri);
  const version = ready ? createHash("sha256").update(JSON.stringify([clientId, redirectUri, clientSecret])).digest("hex") : "";
  return { clientId, redirectUri, clientSecret, ready, version };
}

function publicDirectorySettings() {
  const settings = readDirectorySettings(config.repoRoot);
  const reporter = publicDirectory.publicState();
  return {
    available: settings.mode === "public",
    enabled: settings.mode === "public" && settings.enabled,
    anonymousCountEnabled: settings.anonymousCountEnabled,
    discordInvite: settings.discordInvite,
    mode: settings.mode,
    state: reporter.state || (settings.mode === "public" ? "pending" : "local-only"),
    lastSuccessAt: reporter.lastSuccessAt || null,
    error: reporter.error || null,
    probeEndpoint: reporter.probeEndpoint || null,
    probeState: reporter.probeState || (settings.enabled ? "pending" : "disabled"),
    probeError: reporter.probeError || null
  };
}

// True when the browser labels this request as started by another site.
// Sec-Fetch-Site is set by the browser and cannot be forged by a page. A request
// without the header (an older browser, or plain http) is not refused here.
function isCrossSiteNavigation(req) {
  const fetchSite = String(req.headers["sec-fetch-site"] || "");
  return fetchSite === "cross-site" || fetchSite === "same-site";
}

// Completes the guided Discord setup from an OWNER session. No password here:
// authorization is the owner session itself (which was created by entering the
// password to START setup), plus the requirement that the captured Discord
// identity OWNS the chosen server -- so the person turning this on is the
// server's owner and becomes the console Owner. The console password is the
// break-glass path, not a step in this flow.
async function discordSetupFinalize(req, res, session) {
  const auditUrl = sanitizedUrl(req, "/api/setup/discord-finalize");
  const deny = (status, payload, reason) => { audit(config, auditUrl, "setup.discord-finalize", { ok: false, reason }); return json(res, status, payload); };
  const body = await readJson(req);
  if (!body || typeof body !== "object" || Array.isArray(body)) return deny(400, { error: "Request body must be a JSON object." }, "malformed_body");
  if (!config.authDisabled && !csrfTokenMatches(req.headers["x-csrf-token"], session.csrf)) return deny(403, { error: "Your setup session expired. Start Discord setup again." }, "csrf");
  const captured = session.pendingDiscordSetup;
  if (!captured) return deny(400, { error: "Continue with Discord first." }, "no_identity");
  // The captured identity is only good for a short window after Discord
  // authorized it; an old capture left in a long-lived owner session is refused.
  if (setupIdentityExpired(captured)) {
    delete session.pendingDiscordSetup;
    return deny(400, { error: "Your Discord sign-in is too old to use. Connect with Discord again, then save within 10 minutes.", requiresAuthorization: true }, "identity_expired");
  }
  if (captured.applicationVersion && captured.applicationVersion !== readDiscordSetupApplication().version) {
    delete session.pendingDiscordSetup;
    return deny(409, { error: "The application settings changed. Connect with Discord again before saving access roles.", requiresAuthorization: true }, "application_changed");
  }
  const guildId = String(body.guildId || "").trim();
  const guild = captured.guilds.find((g) => g.id === guildId);
  if (!guild) return deny(400, { error: "Choose one of your Discord servers." }, "guild_not_in_list");
  if (!guild.owner) return deny(403, { error: `You do not own ${guild.name}. Only that server's owner can connect it to this console.` }, "not_guild_owner");
  // Requiring Discord 2FA for owner/admin while the operator's OWN Discord
  // account has no 2FA would lock them out of the Discord sign-in path the
  // moment the console restarts (their session resolves to owner -> MFA gate ->
  // 403). Their mfa_enabled state was captured at OAuth time, so refuse the
  // combination with an actionable message rather than shipping a self-lockout.
  const wantMfaRequirement = body.requireMfa !== false;
  if (wantMfaRequirement && !captured.mfaEnabled) {
    return deny(400, {
      error: "Your Discord account does not have two-factor authentication enabled, but you asked to require it for Owner and Admin. Enable 2FA on your Discord account and try again, or clear the two-factor requirement -- otherwise you would lock yourself out of Discord sign-in.",
    }, "operator_mfa_missing");
  }
  // DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP is deliberately NOT written here:
  // this wizard has no field for it, so unconditionally forcing it to
  // "0" on every run silently clobbered an operator's already-configured
  // bootstrap allowlist (DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP=1 +
  // DISCORD_OAUTH_OWNER_ALLOWLIST, the documented way to grant Owner to a
  // second Discord account) the moment they re-ran setup just to add a role
  // mapping. The sibling manual path (writeOAuthConfig) already gets this
  // right by only writing keys the request body actually includes -- match it.
  const fields = {
    DISCORD_HOME_GUILD_ID: guildId,
    DISCORD_CONSOLE_ADMIN_ROLE_IDS: String(body.adminRoleIds || "").trim(),
    DISCORD_CONSOLE_MODERATOR_ROLE_IDS: String(body.moderatorRoleIds || "").trim(),
    DISCORD_CONSOLE_PLAYER_ROLE_IDS: String(body.playerRoleIds || "").trim(),
    DISCORD_OAUTH_REQUIRE_MFA_TIERS: wantMfaRequirement ? "owner,admin" : "none",
  };
  for (const [key, value] of Object.entries(fields)) {
    const error = validateOAuthWriteConfigKey(key, value);
    if (error) return deny(400, { error }, "invalid_field");
  }
  const conflicts = roleTierConflicts({
    admin: parseRoleIdList(fields.DISCORD_CONSOLE_ADMIN_ROLE_IDS),
    moderator: parseRoleIdList(fields.DISCORD_CONSOLE_MODERATOR_ROLE_IDS),
    player: parseRoleIdList(fields.DISCORD_CONSOLE_PLAYER_ROLE_IDS),
  });
  if (conflicts.length) return deny(400, { error: `Each Discord role can map to only one access level. ${describeRoleTierConflicts(conflicts)}` }, "role_mapping_unsound");
  await updateEnvFileValues(fields);
  // A live marker so the sign-in page can say "configured, restart pending"
  // instead of showing the setup entry again (which loops). config reads .env
  // only at boot; boot removes this marker once discordOAuthConfigured is true.
  try { writeFileSync(resolve(config.generatedDir, "discord-setup-pending-restart"), `${guildId}\n`, { mode: 0o600 }); } catch { /* best effort */ }
  endSessionsForSecurityChange(auditUrl, "discord_setup_changed", session, res);
  audit(config, auditUrl, "setup.discord-finalize", { ok: true, guildId, userId: captured.userId, keys: Object.keys(fields) });
  delete session.pendingDiscordSetup;
  markConsoleRestartPending("Discord sign in setup was finished", null);
  return json(res, 200, { ok: true, guild: { id: guild.id, name: guild.name }, owner: { id: captured.userId, username: captured.username }, restartRequired: true });
}

async function saveOAuthClientSecret(req, res) {
  // Env-managed = read-only from Settings, same contract as
  // adminPasswordEnvManaged. readInlineOrFile() gives DISCORD_OAUTH_CLIENT_SECRET
  // precedence over the
  // file this route writes, so writing the file here used to silently do
  // nothing useful -- the inline value stayed authoritative after the next
  // restart, while this route still reported 200. Refuse outright instead of
  // writing a file that would just be shadowed.
  if (config.discordOAuthClientSecretEnvManaged) {
    return json(res, 400, { error: "The Discord Client Secret is managed by DISCORD_OAUTH_CLIENT_SECRET. Update the environment value instead." });
  }
  const body = (await readJson(req)) || {}; // guard: readJson returns null for a literal `null` body
  const secret = body.secret;
  if (!secret || String(secret).length < 20) {
    return json(res, 400, { error: "Client secret must be at least 20 characters." });
  }
  const dir = config.secretsDir;
  mkdirSync(dir, { recursive: true });
  const path = resolve(dir, "discord-oauth-client-secret.txt");
  if (existsSync(path) && readFileSync(path, "utf8").trim().length > 0 && !body.overwrite) {
    return json(res, 409, { error: "A client secret already exists. Set 'overwrite: true' to replace it." });
  }
  try {
    writeFileSync(path, `${String(secret).trim()}\n`, { mode: 0o600 });
    chmodSync(path, 0o600);
  } catch (error) {
    return json(res, 500, { error: "Failed to save client secret." });
  }
  endSessionsForSecurityChange(sanitizedUrl(req, "/api/setup/save-oauth-secret"), "discord_setup_changed", req.authSession, res);
  audit(config, sanitizedUrl(req, "/api/setup/save-oauth-secret"), "setup.save-oauth-secret", { secret: "<redacted>", overwrite: Boolean(body.overwrite) });
  return json(res, 200, { ok: true });
}

const DISCORD_SNOWFLAKE_RE = /^\d{17,19}$/;

function validateOAuthWriteConfigKey(key, value) {
  const v = String(value || "").trim();
  if (!v) return null;
  switch (key) {
    case "DISCORD_HOME_GUILD_ID":
    case "DISCORD_OAUTH_CLIENT_ID":
      if (!DISCORD_SNOWFLAKE_RE.test(v)) return `Invalid Discord snowflake for ${key}`;
      break;
    case "DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP":
      if (v !== "0" && v !== "1") return `${key} must be "0" or "1"`;
      break;
    case "DISCORD_OAUTH_OWNER_ALLOWLIST":
      if (v) {
        const items = v.split(",").map((item) => item.trim()).filter(Boolean);
        if (items.some((item) => !DISCORD_SNOWFLAKE_RE.test(item))) return `${key} must be comma-separated Discord user IDs (17-19 digits each)`;
      }
      break;
    case "DISCORD_OAUTH_REDIRECT_URI":
      if (!isSafeRedirectUri(v)) return `${key} must be an http or https URL made only of letters, digits and . _ ~ : / ? # @ & = % + -`;
      break;
    case "DISCORD_CONSOLE_ADMIN_ROLE_IDS":
    case "DISCORD_CONSOLE_MODERATOR_ROLE_IDS":
    case "DISCORD_CONSOLE_PLAYER_ROLE_IDS": {
      const items = v.split(",").map((item) => item.trim()).filter(Boolean);
      if (items.some((item) => !DISCORD_SNOWFLAKE_RE.test(item))) return `${key} must be comma-separated Discord role IDs (17-19 digits each)`;
      break;
    }
    case "DISCORD_OAUTH_REQUIRE_MFA_TIERS": {
      if (v.trim().toLowerCase() === "none") break;
      const bad = v.split(",").map((item) => item.trim().toLowerCase()).filter(Boolean).filter((t) => !["owner","admin","moderator","player"].includes(t));
      if (bad.length) return `${key} may only list tiers (owner, admin, moderator, player)`;
      break;
    }
  }
  return null;
}

async function writeOAuthConfig(req, res) {
  const body = (await readJson(req)) || {}; // guard: readJson returns null for a literal `null` body
  const allowed = [
    "DISCORD_HOME_GUILD_ID",
    "DISCORD_OAUTH_CLIENT_ID",
    "DISCORD_OAUTH_REDIRECT_URI",
    "DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP",
    "DISCORD_OAUTH_OWNER_ALLOWLIST",
    "DISCORD_CONSOLE_ADMIN_ROLE_IDS",
    "DISCORD_CONSOLE_MODERATOR_ROLE_IDS",
    "DISCORD_CONSOLE_PLAYER_ROLE_IDS",
    "DISCORD_OAUTH_REQUIRE_MFA_TIERS"
  ];
  // Validate every submitted key first, then the mapping as a whole -- the
  // submitted values merged over what is already saved, so a partial update
  // cannot create a conflict with a field it did not touch. Nothing is written
  // until both pass (separation of duties: one role, one tier).
  for (const key of allowed) {
    if (body[key] === undefined) continue;
    const error = validateOAuthWriteConfigKey(key, body[key]);
    if (error) return json(res, 400, { error });
  }
  const current = readSetupConfigValues();
  // A null field value means "clear this field", not the literal string "null":
  // validation collapses null -> "" (a valid empty), so the write/merge paths
  // must do the same or they persist DISCORD_OAUTH_REDIRECT_URI=null (non-empty,
  // so OAuth reads as configured while every sign-in fails at Discord).
  const merged = (key) => body[key] !== undefined ? (body[key] == null ? "" : String(body[key]).trim()) : (current[key] || "");
  const conflicts = roleTierConflicts({
    admin: parseRoleIdList(merged("DISCORD_CONSOLE_ADMIN_ROLE_IDS")),
    moderator: parseRoleIdList(merged("DISCORD_CONSOLE_MODERATOR_ROLE_IDS")),
    player: parseRoleIdList(merged("DISCORD_CONSOLE_PLAYER_ROLE_IDS")),
  });
  if (conflicts.length) {
    audit(config, req, "setup.write-oauth-config", { ok: false, reason: "role_mapping_unsound", conflicts: conflicts.map((c) => c.roleId) });
    return json(res, 400, { error: `Each Discord role can map to only one access level. ${describeRoleTierConflicts(conflicts)} Owner is never a role: it is the Discord server's owner.` });
  }
  const changes = [];
  const oauthFields = {};
  for (const key of allowed) {
    if (body[key] === undefined) continue;
    // validateOAuthWriteConfigKey() validates a TRIMMED copy
    // (`String(value || "").trim()`), so the persisted value is trimmed the
    // same way: leading or trailing whitespace in a submitted guild/client ID
    // (or any other field) would pass validation yet be written verbatim to
    // .env, silently disabling Discord OAuth after the next restart (a
    // snowflake with trailing whitespace never equals Discord's real one).
    oauthFields[key] = body[key] == null ? "" : String(body[key]).trim();
    changes.push(key);
  }
  if (changes.length) await updateEnvFileValues(oauthFields);
  if (changes.length) endSessionsForSecurityChange(req, "discord_setup_changed", req.authSession, res);
  audit(config, req, "setup.write-oauth-config", { keys: changes });
  return json(res, 200, { ok: true, changes });
}

function readSetupConfigValues() {
  // SETUP_CONFIG_KEYS (server-info fields, shared with writeConfig()) plus the
  // Discord OAuth fields writeOAuthConfig() owns -- this reader is the shared
  // "current merged config" source both writers and the TOTP-issuer lookup
  // (SERVER_TITLE) read from.
  const allowed = [...SETUP_CONFIG_KEYS,
    "DISCORD_HOME_GUILD_ID", "DISCORD_OAUTH_CLIENT_ID", "DISCORD_OAUTH_REDIRECT_URI", "DISCORD_OAUTH_ALLOW_OWNER_BOOTSTRAP", "DISCORD_OAUTH_OWNER_ALLOWLIST",
    "DISCORD_CONSOLE_ADMIN_ROLE_IDS", "DISCORD_CONSOLE_MODERATOR_ROLE_IDS", "DISCORD_CONSOLE_PLAYER_ROLE_IDS", "DISCORD_OAUTH_REQUIRE_MFA_TIERS"];
  const values = {};
  for (const file of [resolve(config.repoRoot, ".env"), resolve(config.generatedDir, "battlegroup.env")]) {
    if (!existsSync(file)) continue;
    for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
      const parsed = parseEnvLine(rawLine);
      if (!parsed || !allowed.includes(parsed.key) || values[parsed.key] !== undefined) continue;
      values[parsed.key] = parsed.value;
    }
  }
  // Checked by actual trimmed content, not existsSync -- an empty or
  // whitespace-only secret file (a botched write, a stray `touch`) used to
  // still report as "saved" here, so the setup screen and Settings UI both
  // showed the secret as already configured while every real token exchange
  // silently sent client_secret="" (mirrors config.js's
  // discordOAuthConfigured/discordOAuthAppConfigured check).
  try {
    if (readFileSync(resolve(config.secretsDir, "discord-oauth-client-secret.txt"), "utf8").trim()) values._discordOAuthSecretSaved = "1";
  } catch { /* file missing or unreadable -- not saved */ }
  return values;
}

// One-time, idempotent migration: for each of coriolis_cycle_start_hour and
// _day, if this deployment's SERVER_REGION has a known regional value and the
// field has never been explicitly saved, write it once. Deliberately
// server-side and global-scope-only, not driven by the Maps UI -- an earlier
// version fired this from a frontend effect keyed off "field still at its
// schema default", which could not tell "never saved" from "explicitly saved
// to the default" (looped forever on a Europe deployment, whose region hour
// equals the default -- coriolis_cycle_start_day's default equals the
// region value for 3 of 5 regions, so this class of bug is not a one-region
// edge case here) and pinned whichever scope an admin happened to have open
// (breaking Global -> Map -> Partition inheritance). Idempotency here is by
// ini-key presence per field (checked in Python), never by value, so it is
// safe to call on every startup. Both fields are migrated in one Python
// invocation/profile write -- see migrate_coriolis_region_fields -- so a
// startup that needs to migrate both can't leave one written and the other
// not. Mirrors the fire-and-forget migration pattern already used for
// initializeDiscordAdapterSchema/ensureExchangeHistory below.
async function migrateCoriolisRegionFields() {
  const region = readSetupConfigValues().SERVER_REGION || "";
  if (!region) return;
  const result = await runDune(config, buildDuneArgs("userSettingsMigrateCoriolisRegionFields", { region }), { timeoutMs: 8000 });
  const [status, detail] = String(result.stdout || "").trim().split(":");
  if (status !== "migrated") return;
  audit(config, null, "maps.user-settings.auto-migrate", { scope: "global", fields: detail, region });
  markDeferredRestartPending(config, "Coriolis cycle start settings (region default)");
}

function readEnvFileValue(key) {
  const file = resolve(config.repoRoot, ".env");
  if (!existsSync(file)) return "";
  for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
    const parsed = parseEnvLine(rawLine);
    if (parsed?.key === key) return parsed.value;
  }
  return "";
}

function readMapsRuntimeSettings() {
  const raw = readEnvFileValue("DUNE_ALWAYS_ON_STARTUP_PARALLELISM") || process.env.DUNE_ALWAYS_ON_STARTUP_PARALLELISM || "";
  const parsed = Number(raw);
  const protectionEnabled = (readEnvFileValue("DUNE_ALWAYS_ON_HOST_MEMORY_SAFETY") || process.env.DUNE_ALWAYS_ON_HOST_MEMORY_SAFETY || "1") !== "0";
  const configuredReserve = readEnvFileValue("DUNE_ALWAYS_ON_HOST_MEMORY_RESERVE_GIB") || process.env.DUNE_ALWAYS_ON_HOST_MEMORY_RESERVE_GIB || "";
  const safety = calculateAlwaysOnHostMemorySafety(
    totalmem(),
    configuredReserve
  );
  const automaticSafety = calculateAlwaysOnHostMemorySafety(totalmem());
  const safeMaximum = protectionEnabled
    ? Math.min(MAX_ALWAYS_ON_STARTUP_PARALLELISM, safety.recommendedParallelism)
    : MAX_ALWAYS_ON_STARTUP_PARALLELISM;
  const value = Number.isInteger(parsed) && parsed >= 1
    ? Math.min(parsed, safeMaximum)
    : DEFAULT_ALWAYS_ON_STARTUP_PARALLELISM;
  return {
    alwaysOnStartupParallelism: value,
    configuredAlwaysOnStartupParallelism: Number.isInteger(parsed) && parsed >= 1 ? parsed : value,
    defaultAlwaysOnStartupParallelism: DEFAULT_ALWAYS_ON_STARTUP_PARALLELISM,
    maxAlwaysOnStartupParallelism: safeMaximum,
    configured: Boolean(raw),
    hostMemoryProtectionEnabled: protectionEnabled,
    hostMemorySafetyLimited: protectionEnabled && Number.isInteger(parsed) && parsed > safeMaximum,
    physicalMemoryGiB: safety.physicalMemoryGiB,
    hostMemoryReserveGiB: safety.reserveGiB,
    automaticHostMemoryReserveGiB: automaticSafety.reserveGiB,
    hostMemoryReserveConfigured: Boolean(configuredReserve)
  };
}

async function mapsRuntimeSettingsRoute(req, res) {
  const body = await readJson(req);
  const value = Number(body.alwaysOnStartupParallelism);
  const protectionEnabled = body.hostMemoryProtectionEnabled;
  const reserveValue = body.hostMemoryReserveGiB;
  if (typeof protectionEnabled !== "boolean") {
    return json(res, 400, { error: "Host memory protection must be enabled or disabled explicitly." });
  }
  const automaticReserve = reserveValue === null || reserveValue === "" || reserveValue === undefined;
  const reserveGiB = automaticReserve ? null : Number(reserveValue);
  const physicalMemoryGiB = calculateAlwaysOnHostMemorySafety(totalmem()).physicalMemoryGiB;
  if (!automaticReserve && (!Number.isInteger(reserveGiB) || reserveGiB < 1 || reserveGiB >= physicalMemoryGiB)) {
    return json(res, 400, { error: `Physical RAM reserve must be a whole number from 1 to ${Math.max(1, physicalMemoryGiB - 1)} GB, or Automatic.` });
  }
  const safety = calculateAlwaysOnHostMemorySafety(totalmem(), automaticReserve ? "" : String(reserveGiB));
  const safeMaximum = protectionEnabled
    ? Math.min(MAX_ALWAYS_ON_STARTUP_PARALLELISM, safety.recommendedParallelism)
    : MAX_ALWAYS_ON_STARTUP_PARALLELISM;
  if (!Number.isInteger(value) || value < 1 || value > safeMaximum) {
    return json(res, 400, { error: `Always-on startup parallelism must be a whole number from 1 to ${safeMaximum} with these protection settings.` });
  }
  await updateEnvFileValues({
    DUNE_ALWAYS_ON_STARTUP_PARALLELISM: String(value),
    DUNE_ALWAYS_ON_HOST_MEMORY_SAFETY: protectionEnabled ? "1" : "0",
    DUNE_ALWAYS_ON_HOST_MEMORY_RESERVE_GIB: automaticReserve ? "" : String(reserveGiB),
  });
  process.env.DUNE_ALWAYS_ON_STARTUP_PARALLELISM = String(value);
  process.env.DUNE_ALWAYS_ON_HOST_MEMORY_SAFETY = protectionEnabled ? "1" : "0";
  process.env.DUNE_ALWAYS_ON_HOST_MEMORY_RESERVE_GIB = automaticReserve ? "" : String(reserveGiB);
  audit(config, req, "maps.runtime-settings", {
    DUNE_ALWAYS_ON_STARTUP_PARALLELISM: value,
    DUNE_ALWAYS_ON_HOST_MEMORY_SAFETY: protectionEnabled ? 1 : 0,
    DUNE_ALWAYS_ON_HOST_MEMORY_RESERVE_GIB: automaticReserve ? "automatic" : reserveGiB
  });
  return json(res, 200, readMapsRuntimeSettings());
}

function parseEnvLine(line) {
  const text = String(line || "").trim();
  if (!text || text.startsWith("#")) return null;
  const index = text.indexOf("=");
  if (index <= 0) return null;
  const key = text.slice(0, index).trim();
  const value = unquoteEnv(text.slice(index + 1).trim());
  return { key, value };
}

async function carePackageAutoTick() {
  if (carePackageAutoRunning) return;
  if (Date.now() < carePackageAutoNextAllowedRun) return;
  let kit;
  try {
    await maintainCarePackageHistory(config);
    kit = carePackageConfig(config);
  } catch (error) {
    console.error(`Care Package auto-grant config read failed: ${redact(error?.message || "Unexpected error.")}`);
    return;
  }
  const hasEnabledRule = Array.isArray(kit.autoGrantRules) && kit.autoGrantRules.some((rule) => rule.enabled);
  if (!kit.enabled || !hasEnabledRule) return;
  const intervalMs = Math.max(60, Number(kit.autoGrantIntervalSeconds) || 60) * 1000;
  if (Date.now() - carePackageAutoLastRun < intervalMs) return;
  carePackageAutoRunning = true;
  carePackageAutoLastRun = Date.now();
  try {
    const players = await duneDb.listAllPlayers(db, {});
    if (players.capabilities?.players === false) return;
    const result = await runCarePackageAutoScan(config, players.rows || [], "auto", { db });
    if (result.granted || result.failed) {
      console.log(`Care Package auto-grant scan: granted=${result.granted || 0} skipped=${result.skipped || 0} failed=${result.failed || 0}`);
    }
    if (result.granted || result.skipped || result.failed) {
      audit(config, null, "care-package.auto-scan", { supported: true, granted: result.granted || 0, skipped: result.skipped || 0, failed: result.failed || 0 });
    }
    carePackageAutoNextAllowedRun = 0;
  } catch (error) {
    carePackageAutoNextAllowedRun = Date.now() + BACKGROUND_SCAN_FAILURE_BACKOFF_MS;
    console.error(`Care Package auto-grant scan failed: ${redact(error?.message || "Unexpected error.")}`);
  } finally {
    carePackageAutoRunning = false;
  }
}

async function messageOfTheDayAutoTick() {
  if (messageOfTheDayAutoRunning) return;
  const now = Date.now();
  if (now < messageOfTheDayAutoNextAllowedRun || now - messageOfTheDayAutoLastRun < 10000) return;
  let settings;
  try {
    settings = readMessageOfTheDay(config).settings;
  } catch (error) {
    messageOfTheDayAutoNextAllowedRun = Date.now() + BACKGROUND_SCAN_FAILURE_BACKOFF_MS;
    console.error(`Message of the Day config read failed: ${redact(error?.message || "Unexpected error.")}`);
    return;
  }
  if (!settings.enabled || !String(settings.message || "").trim()) return;
  messageOfTheDayAutoRunning = true;
  messageOfTheDayAutoLastRun = now;
  try {
    const players = await shareInFlight("online-players-10s", () => duneDb.listAllPlayers(db, { status: "online" }));
    if (players.capabilities?.players === false) return;
    const result = await runMessageOfTheDayScan(config, players.rows || [], { db });
    if (result.sent || result.failed) {
      console.log(`Message of the Day scan: sent=${result.sent || 0} failed=${result.failed || 0}`);
      audit(config, null, "message-of-the-day.auto-scan", { supported: true, sent: result.sent || 0, failed: result.failed || 0 });
    }
    messageOfTheDayAutoNextAllowedRun = 0;
  } catch (error) {
    messageOfTheDayAutoNextAllowedRun = Date.now() + BACKGROUND_SCAN_FAILURE_BACKOFF_MS;
    const message = String(error?.message || "Unexpected error.");
    try {
      recordMessageOfTheDayScanFailure(config, error);
    } catch (statusError) {
      console.error(`Message of the Day failure status could not be saved: ${redact(statusError.message || statusError)}`);
    }
    console.error(`Message of the Day scan failed; retrying after backoff: ${redact(message)}`);
  } finally {
    messageOfTheDayAutoRunning = false;
  }
}

async function playerAnnouncementsAutoTick() {
  if (playerAnnouncementsAutoRunning) return;
  const now = Date.now();
  if (now < playerAnnouncementsAutoNextAllowedRun || now - playerAnnouncementsAutoLastRun < 10000) return;
  let settings;
  try {
    settings = readPlayerAnnouncements(config).settings;
  } catch (error) {
    playerAnnouncementsAutoNextAllowedRun = Date.now() + BACKGROUND_SCAN_FAILURE_BACKOFF_MS;
    console.error(`Player announcement config read failed: ${redact(error?.message || "Unexpected error.")}`);
    return;
  }
  if (!settings.joinEnabled && !settings.leaveEnabled) return;
  playerAnnouncementsAutoRunning = true;
  playerAnnouncementsAutoLastRun = now;
  try {
    const players = await shareInFlight("online-players-10s", () => duneDb.listAllPlayers(db, { status: "online" }));
    if (players.capabilities?.players === false) return;
    const result = await runPlayerAnnouncementScan(config, players.rows || [], { db });
    if (result.joined || result.left || result.sent || result.failed) {
      console.log(`Player announcement scan: joined=${result.joined || 0} left=${result.left || 0} sent=${result.sent || 0} failed=${result.failed || 0} skipped_no_recipients=${result.skippedNoRecipients || 0}`);
      audit(config, null, "player-announcements.auto-scan", { supported: true, joined: result.joined || 0, left: result.left || 0, sent: result.sent || 0, failed: result.failed || 0, skippedNoRecipients: result.skippedNoRecipients || 0 });
    }
    playerAnnouncementsAutoNextAllowedRun = 0;
  } catch (error) {
    playerAnnouncementsAutoNextAllowedRun = Date.now() + BACKGROUND_SCAN_FAILURE_BACKOFF_MS;
    const message = String(error?.message || "Unexpected error.");
    if (/connect|database|relation|container|rabbitmq|docker|ECONNREFUSED/i.test(message)) return;
    console.error(`Player announcement scan failed: ${redact(message)}`);
  } finally {
    playerAnnouncementsAutoRunning = false;
  }
}

async function writeConfig(req, res) {
  const body = await readJson(req);
  const allowed = SETUP_CONFIG_KEYS;
  if (body.HOST_DATACENTER_ID !== undefined && !validHostDatacenterId(body.HOST_DATACENTER_ID)) {
    return json(res, 400, { error: "Datacenter ID must be a valid hostname or short ID using only letters, numbers, dots, and hyphens." });
  }
  if (allowed.some(key => body[key] !== undefined && /[\x00-\x1f\x7f]/.test(String(body[key])))) {
    return json(res, 400, { error: "Settings must fit on one line." });
  }
  const fields = {};
  for (const key of allowed) {
    if (body[key] !== undefined) fields[key] = key === "HOST_DATACENTER_ID" ? String(body[key]).trim() : String(body[key]);
  }
  if (Object.keys(fields).length) await updateEnvFileValues(fields);
  audit(config, req, "setup.write-config", { keys: Object.keys(body).filter((key) => allowed.includes(key)) });
  return json(res, 200, { ok: true });
}

async function publicDirectorySettingsRoute(req, res) {
  const body = await readJson(req);
  const hasEnabled = Object.hasOwn(body, "enabled");
  const hasDiscordInvite = Object.hasOwn(body, "discordInvite");
  const hasAnonymousCountEnabled = Object.hasOwn(body, "anonymousCountEnabled");
  if (!hasEnabled && !hasDiscordInvite && !hasAnonymousCountEnabled) {
    return json(res, 400, { error: "No public listing setting was provided." });
  }
  if (hasEnabled && typeof body.enabled !== "boolean") {
    return json(res, 400, { error: "Server listing enabled must be true or false." });
  }
  if (hasAnonymousCountEnabled && typeof body.anonymousCountEnabled !== "boolean") {
    return json(res, 400, { error: "Anonymous server count enabled must be true or false." });
  }
  const current = readDirectorySettings(config.repoRoot);
  if ((hasEnabled || hasDiscordInvite) && current.mode !== "public") {
    return json(res, 409, { error: "Server listing is available only when the server is running in public mode." });
  }
  let discordInvite = current.discordInvite;
  const directoryFields = {};
  if (hasDiscordInvite) {
    discordInvite = normalizeDiscordInvite(body.discordInvite);
    if (discordInvite === null) {
      return json(res, 400, { error: "Enter a valid discord.gg or discord.com/invite link." });
    }
    directoryFields.DUNE_PUBLIC_DIRECTORY_DISCORD_INVITE = discordInvite;
  }
  if (hasEnabled) {
    directoryFields.DUNE_PUBLIC_DIRECTORY_ENABLED = body.enabled ? "true" : "false";
  }
  if (hasAnonymousCountEnabled) {
    directoryFields.DUNE_ANONYMOUS_SERVER_COUNT_ENABLED = body.anonymousCountEnabled ? "true" : "false";
  }
  if (Object.keys(directoryFields).length) await updateEnvFileValues(directoryFields);
  audit(config, req, "settings.public-directory", {
    enabled: hasEnabled ? body.enabled : current.enabled,
    anonymousCountEnabled: hasAnonymousCountEnabled ? body.anonymousCountEnabled : current.anonymousCountEnabled,
    discordInviteConfigured: Boolean(discordInvite)
  });
  await publicDirectory.tick();
  return json(res, 200, { ok: true, publicDirectory: publicDirectorySettings() });
}

async function serverStartupSettingsRoute(req, res) {
  const result = saveServerStartupSettings(config.repoRoot, await readJson(req));
  audit(config, req, "settings.server-startup", result.settings);
  return json(res, 200, { ok: true, ...result });
}

async function publicDirectoryClaimRoute(req, res) {
  const body = await readJson(req);
  const code = String(body.code || "").trim();
  if (!code) return json(res, 400, { error: "Enter the claim code from DuneDocker.app." });
  try {
    const result = await publicDirectory.verifyClaim(code);
    audit(config, req, "settings.public-directory.claim", { claimed: true, roleAssigned: result.roleAssigned === true });
    return json(res, 200, {
      ok: true,
      claimed: true,
      message: "Listing Claimed Successfully"
    });
  } catch (error) {
    return json(res, 400, { error: error?.message || "Unexpected error." });
  }
}

async function saveToken(req, res) {
  const body = await readJson(req);
  writeFuncomToken(config, body.token);
  audit(config, req, "setup.save-token", { token: "<redacted>" });
  return json(res, 200, { ok: true });
}

async function saveServerFuncomToken(req, res) {
  const body = await readJson(req);
  writeFuncomToken(config, body.token);
  audit(config, req, "server.save-funcom-token", { token: "<redacted>" });
  return json(res, 202, { task: startTask(req, "server", "restartAll", {}) });
}

async function funcomTokenCheckRoute(req, res, url) {
  const since = validDockerSince(url.searchParams.get("since")) || "5m";
  const logs = await Promise.all([
    runDockerLogs("director", { since, tail: 600, timeoutMs: 10000 }).catch((error) => ({ stdout: "", stderr: error?.message || "Unexpected error." })),
    runDockerLogs("gateway", { since, tail: 600, timeoutMs: 10000 }).catch((error) => ({ stdout: "", stderr: error?.message || "Unexpected error." }))
  ]);
  const text = logs.map((result) => `${result.stdout || ""}\n${result.stderr || ""}`).join("\n");
  const mismatch = funcomAuthMismatchDetected(text);
  return json(res, 200, {
    ok: !mismatch,
    mismatch,
    checkedSince: since,
    details: mismatch ? matchingFuncomAuthLines(text) : ""
  });
}

async function readJson(req) {
  return readJsonBody(req, config.maxJsonBytes);
}

// readDiscordAdapterTokenForHostedBot: a deliberately-named, thin wrapper
// around routes.js's own readDiscordBotApiToken() -- the hosted-bot
// registration route (below) must forward the SAME token value to
// mentat-backend that this console's own live adapter route validates
// incoming bot requests against (byte-identical), never a second,
// independently-derived value. readDiscordBotApiToken()'s existing
// signature (just `config`) already fits; this wrapper exists only to give
// the hosted-bot call site its own clearly-named call, not to add logic.
function readDiscordAdapterTokenForHostedBot(config) {
  return readDiscordBotApiToken(config);
}

// The one clean refusal for a hosted-bot route when this console has no hosted
// bot service set up (its endpoints have no built-in default).
function refuseHostedServiceNotConfigured(req, res, action) {
  audit(config, req, action, { ok: false, reason: HOSTED_SERVICE_NOT_CONFIGURED_REASON });
  return json(res, 503, { error: HOSTED_SERVICE_NOT_CONFIGURED_MESSAGE, reason: HOSTED_SERVICE_NOT_CONFIGURED_REASON });
}

function auditHostedBotTokenReplaced(req, reason) {
  audit(config, req, "settings.discord-bot.token-regenerated", { reason });
}

// Where the hosted service says an attempt stands, by the confirmation id this browser was
// given. { reachable: false } when the service cannot say.
async function readHostedConfirmationStatus(confirmationId) {
  try {
    const { response, json: body } = await fetchJsonWithTimeoutAndRetry(
      `${config.mentatLinkConfirmationStatusUrl}?confirmationId=${encodeURIComponent(confirmationId)}`,
      { method: "GET" },
      { timeoutMs: 15000 }
    );
    // A page of a proxy, or anything else without a status, says nothing about the invite.
    const status = String(body?.status || "");
    if (!response.ok || !status) return { reachable: false };
    return { reachable: true, status, guildId: String(body?.guildId || ""), guildName: String(body?.guildName || "") };
  } catch {
    return { reachable: false };
  }
}

// sharedWith: what the attempt sent, when that is known (attemptTokenHash).
async function revokeAfterUnconfirmedAttempt(req, sharedWith) {
  const result = await revokeUnconfirmedHostedBotToken(config, sharedWith);
  if (result.tokenReplaced) auditHostedBotTokenReplaced(req, "hosted_bot_attempt_unconfirmed");
  // The adapter that the hosted setup had turned on is switched off again.
  if (result.disabled) audit(config, req, "settings.discord-bot.disabled", { reason: "hosted_bot_attempt_unconfirmed" });
  // Every other attempt sent the same token.
  if (result.tokenReplaced) {
    hostedBotAutoInvitePendingStates.clear();
    warnIfHostedAdapterClosed();
  }
  // The service may still complete it.
  hostedBotAttemptOver();
  return result;
}

// A bot that is refused does not say why, so the log does.
function warnIfHostedAdapterClosed() {
  if (!savedDiscordSettingsUnreadable() && hostedAdapterClosed(config)) {
    console.warn("[discord] WARNING: Hosted Bot is selected but no Discord server is connected, so this console refuses every request from a bot, also from your own. To use your own bot, select Self Hosted in Settings, Discord Bot. If a connection attempt has replaced the token, select Regenerate Token after that. To use the hosted bot, connect a server there.");
  }
}

// Ends the hosted connection and any attempt to make one: the token that it sent goes too.
async function endHostedConnection(options) {
  const ended = await hostedUnregister.end(options);
  hostedBotAutoInvitePendingStates.clear();
  hostedBotAttemptOver();
  return ended;
}

// Makes a change that may leave the hosted bot for the operator's own: the service is
// then told first. Returns { result, removal } (hostedUnregister.end).
async function changeDeploymentChoice(req, choice, change) {
  if (choice === "self-hosted") return endHostedConnection({ trigger: "self_hosted", req, change });
  return { result: await change(), removal: null };
}

function rememberAttemptToken(ref, sharedWith) {
  if (!sharedWith) return;
  hostedAttemptTokens.set(ref, sharedWith);
  if (hostedAttemptTokens.size > MAX_HOSTED_ATTEMPTS) hostedAttemptTokens.delete(hostedAttemptTokens.keys().next().value);
}

// The hash of the token that a confirmed attempt sent. After a restart only its control
// key still says so. undefined: this server is the connected one already, so there is
// nothing to match. null: unknown, which matches no token.
function attemptTokenHash(confirmationId, guildId) {
  const ref = controlKeyRef("confirmation", confirmationId);
  const known = hostedAttemptTokens.get(ref) || pendingTokenHash(config, ref);
  if (known) return known;
  return readDiscordBotSettingsState(config).hostedBotConnectedGuildId === guildId ? undefined : null;
}

// Whether to send a control key with a registration: "off", "unsupported" or "send".
// A service that cannot store one refuses the whole registration, so it is asked
// first; when it cannot say, the key is sent, as the contract allows with any
// service. Takes up to 5 seconds: call it before the adapter token is read, so that
// a token replaced meanwhile is not the one sent.
async function hostedControlKeySupport() {
  if (!hostedControlConfigured(config)) return "off";
  try {
    const client = createHostedControlClient({ baseUrl: config.mentatLinkConsolesBaseUrl, attemptTimeoutMs: 5000, budgetMs: 5000 });
    return (await client.capabilities()).features.includes("control.v1") ? "send" : "unsupported";
  } catch {
    return "send";
  }
}

// After the role IDs were saved: { roleSync }, or {} when they go nowhere else.
async function sendSavedRoles(req) {
  const roleSync = await hostedRoleSync.push("save", req);
  return roleSync.state === "off" || roleSync.state === "not_connected" ? {} : { roleSync };
}

// The service keeps the mapping it had when a server is registered again, whoever
// set it. With no role set here nothing is sent: the setup asks for the roles after
// this step, and until then the page shows a difference.
async function sendRolesAfterConnecting(req) {
  if (hostedRolesAreSet()) await hostedRoleSync.push("connect", req);
}

// Call before the current token is sent to the hosted bot service. Returns its hash.
async function recordHostedBotTokenShared(adapterToken) {
  const sharedWith = await markHostedBotTokenShared(config, adapterToken);
  watchHostedBotAttempt();
  return sharedWith;
}

// An attempt can end without the console hearing of it: the sign-in window or
// the console tab is closed, or the sign-in expires. This ends it from here.
function watchHostedBotAttempt(delayMs = HOSTED_BOT_ATTEMPT_TTL_MS) {
  clearTimeout(hostedBotAttemptTimer);
  hostedBotAttemptTimer = setTimeout(() => { void endUnconfirmedHostedBotAttempt(); }, delayMs);
  hostedBotAttemptTimer.unref?.();
}

// One attempt is over. Removals that waited for it go on, unless another is open.
function hostedBotAttemptOver() {
  // Shared and nothing connected: an attempt without a control key may still be waiting.
  const { shared, guildId } = readHostedConnection(readDiscordAdapterTokenForHostedBot(config));
  if (!(shared && !guildId) && !hostedBotAutoInvitePendingStates.open() && !pendingInvites(config).length) stopHostedBotAttemptTimer();
  hostedUnregister.arm();
}

function stopHostedBotAttemptTimer() {
  clearTimeout(hostedBotAttemptTimer);
  hostedBotAttemptTimer = null;
}

// Asks for the invites that wait for the owner. The page does so too, but it may be closed,
// and the service forgets a confirmation after 5 minutes.
function watchHostedInvites() {
  clearTimeout(hostedInviteTimer);
  hostedInviteTimer = setTimeout(async () => {
    await askForHostedInvites();
    if (hostedBotAttemptTimer !== null && pendingInvites(config).length) watchHostedInvites();
  }, INVITE_POLL_MS);
  hostedInviteTimer.unref?.();
}

async function askForHostedInvites() {
  if (!hostedConfirmationStatusConfigured(config)) return;
  for (const { ref, confirmationId, ...invite } of pendingInvites(config)) {
    try {
      const askedAt = Date.now();
      const { reachable, status, guildId, guildName } = await readHostedConfirmationStatus(confirmationId);
      if (reachable && status === "pending") await hostedInviteHeard(config, ref, askedAt);
      const outcome = reachable ? inviteOutcome(status, invite, Date.now()) : "pending";
      // It stays open: a later answer may still say what became of it. At its time limit it
      // goes on file with its key (endUnconfirmedHostedBotAttempt).
      if (outcome === "gone") await hostedInviteGone(config, ref);
      if (outcome === "ended") {
        const sharedWith = attemptTokenHash(confirmationId);
        await dropHostedControlKey(config, ref);
        // A newer attempt with the same token goes on: only the last one ends the token.
        if (pendingInvites(config).length || hostedBotAutoInvitePendingStates.open() || hostedBotAutoInviteStartInFlight) continue;
        await revokeAfterUnconfirmedAttempt(null, sharedWith);
      }
      if (!reachable || status !== "confirmed" || !DISCORD_SNOWFLAKE_RE.test(guildId) || hostedUnregister.busy()) continue;
      const recorded = await confirmHostedBotConnection(config, { guildId, guildName, controlKeyRef: ref, sharedWith: attemptTokenHash(confirmationId, guildId) });
      if (recorded.reason === "token_replaced") hostedUnregister.kick({ confirmationId });
      else if (recorded.controlKey !== "kept") { // "kept": the page's own poll recorded it
        hostedBotAttemptOver();
        audit(config, null, "hosted-bot.auto-invite.confirmed", { ok: true });
        await sendRolesAfterConnecting(null);
      }
    } catch (error) {
      console.warn(`[discord] WARNING: a confirmed hosted bot connection could not be recorded (${error.code || "write failed"}); trying again shortly.`);
    }
  }
}

async function endUnconfirmedHostedBotAttempt() {
  // Before the token goes: the owner may have confirmed since it was last asked.
  const timer = hostedBotAttemptTimer;
  if (timer !== null) await askForHostedInvites();
  // It was settled, or a new attempt has started meanwhile, with a time of its own.
  if (hostedBotAttemptTimer !== timer) return;
  if (hostedBotAutoInviteStartInFlight) {
    watchHostedBotAttempt(HOSTED_BOT_ATTEMPT_RETRY_MS);
    return;
  }
  try {
    await revokeAfterUnconfirmedAttempt(null);
    // Those that a connected server keeps the token of.
    await endHostedInvites(config);
  } catch (error) {
    console.warn(`[discord] WARNING: the token shared with the hosted bot service could not be replaced (${error.code || "write failed"}); trying again shortly.`);
    watchHostedBotAttempt(HOSTED_BOT_ATTEMPT_RETRY_MS);
    return;
  }
  stopHostedBotAttemptTimer();
  hostedUnregister.arm();
}

function isHttpsUrl(value) {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function mockCommand(operation) {
  return { operation, stdout: `Mock ${operation} output\n`, stderr: "", exitCode: 0 };
}

// Best-effort client address, IPv4-mapped IPv6 unwrapped. No X-Forwarded-For
// handling: a verified project-TLS
// identity or CONSOLE_TRUSTED_PROXY_IPS resolves the caller instead of the proxy. Per-key limits are unaffected: they key
// on the key id, not on this.
function remoteIpOf(req) {
  return clientIpOf(req) || null;
}

// The caller's address for the allowlist, API-key audit entries and limiters. Precedence:
// (1) a signed project-TLS identity (req.trustedClientAddress differs from the raw peer);
// (2) "" where the address is unknown, which never matches an allowlist: the
//     write-bridge Unix socket and the managed HTTPS relay;
// (3) otherwise resolveClientIp(), which honours X-Forwarded-For only from a
// CONSOLE_TRUSTED_PROXY_IPS peer.
function clientIpOf(req) {
  const trusted = req.trustedClientAddress;
  if (trusted === "") return "";
  const peer = String(req?.socket?.remoteAddress || "").replace(/^::ffff:/, "");
  if (trusted && trusted !== peer) return trusted;
  return resolveClientIp(req, config.trustedProxyIps);
}

function loginRateLimitKey(req) {
  // clientIpOf prefers a verified TLS-front identity, then X-Forwarded-For
  // from a declared trusted proxy, then the socket peer.
  return clientIpOf(req) || req.socket?.remoteAddress || "unknown";
}

// `session` names the signed-in identity for a row written before (or outside)
// the main gate sets req.authSession, so the row carries principal and address.
function sanitizedUrl(req, path, session) {
  // `headers` is a prototype getter on the request, so a plain spread would drop it
  // (and with it the forwarded-address header the row's client address is read from).
  const copy = { ...req, url: path, headers: req.headers };
  return session ? { ...copy, authSession: session } : copy;
}

// A refused WRITE (reads are not audited: a denied page view is not a change attempt).
function auditWriteRefusal(req, reason) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method || "")) return;
  auditRefusal(req, "request.refused", reason, { status: 403 });
}

// Refusal rows: one row per key and minute, separate budgets for anonymous rows (an overall cap
// and a per-address one) and identified rows (a session or known-browser principal, with an overall
// and a per-principal cap), and whatever was held back is counted (`suppressed` on the next row for
// the key, and a `request.refused.suppressed` summary row per minute), never silently dropped.
const refusalAuditGate = createRefusalAuditGate();
setInterval(() => {
  const held = refusalAuditGate.drain();
  if (held.total > 0) audit(config, "/internal/refusal-audit", "request.refused.suppressed", { ok: false, count: held.total, identified: held.identified, anonymous: held.anonymous, byReason: held.byLabel });
}, 60 * 1000).unref();

// One audit row for a refused request (#1792). `session` is the signed-in identity, when there is
// one; `bucket` names the limiter bucket (a known browser's own, for example) so that a blocked
// known browser is not held back because the shared address was noted first. The row stores the
// request path only: the query string is attacker-controlled and up to 16 KB, and no other row keeps it.
function auditRefusal(req, action, reason, { path, session, status, bucket = "", extra = {} } = {}) {
  const who = session || req.authSession || null;
  const key = `refused:${action}:${reason}:${remoteIpOf(req) || "unknown"}:${who?.userId || who?.tier || "-"}:${bucket}`;
  // Identified only by something a valid cookie proved: a session, or a known browser's / held
  // session's own limiter bucket. Nothing the caller merely claims.
  const principal = who ? `${who.userId ? "user" : "session"}:${who.userId || who.tier || "owner"}` : (/^(device|session):/.test(bucket) ? bucket : "");
  const gate = refusalAuditGate.check(key, `${action}:${reason}`, { principal, address: remoteIpOf(req) || "" });
  if (!gate.write) return;
  const pathOnly = path || String(req.url || "").split("?")[0].slice(0, 300);
  audit(config, sanitizedUrl(req, pathOnly, who), action, { ok: false, reason, ...(status ? { status } : {}), ...(gate.suppressed ? { suppressed: gate.suppressed } : {}), ...extra });
}

// Gate for the Tier 3 enrollment endpoints: requires a valid, enroll-scoped
// session (the short-lived one issued by /login when no factor is configured),
// and enforces CSRF on the POST the same way requireAuth does for normal
// sessions. Returns the live session (so callers can stash the pending secret on
// it) or null after writing the response.
function requireEnrollmentSession(req, res) {
  const session = auth.readSession(req);
  if (!session || !SETUP_SCOPES.has(session.scope)) {
    json(res, 403, { error: "Sign in to begin two-factor setup." });
    return null;
  }
  if (!config.authDisabled && !csrfTokenMatches(req.headers["x-csrf-token"], session.csrf)) {
    json(res, 403, { error: "Your setup session expired. Sign in again to restart two-factor setup." });
    return null;
  }
  if (session.confirmingTotp) {
    json(res, 409, { error: "Authenticator confirmation is already in progress." });
    return null;
  }
  if (session.enrollmentParentId) {
    const parent = auth.readSessionById(session.enrollmentParentId);
    if (!parent || parent.scope || parent.tier !== "owner") {
      json(res, 403, { error: "The account that started setup is no longer signed in. Sign in again to continue." });
      return null;
    }
  }
  return session;
}

// Sends the browser back into the console after a successful callback. A
// redirect needs no script, so it works under the console's script-src 'self'
// policy. The SameSite=Lax session cookie set on this response is sent with the
// top-level GET that follows.
function oauthRedirect(res, location) {
  res.writeHead(303, withSecurityHeaders({ location }));
  res.end();
}

// True for a browser navigation: the request names text/html with a quality above zero and does not
// rank JSON ahead of it. `text/html;q=0` means "not acceptable", so it is not a page request.
// fetch() and curl send */* or application/json and so keep getting JSON.
function acceptsHtmlPage(req) {
  const entries = String(req.headers?.accept || "").split(",").map((part, index) => {
    const [type, ...params] = part.trim().split(";").map((piece) => piece.trim());
    const q = params.map((p) => /^q\s*=\s*([0-9.]+)$/i.exec(p)).find(Boolean);
    const quality = q ? Number(q[1]) : 1;
    return { type: type.toLowerCase(), quality: Number.isFinite(quality) ? quality : 1, index };
  });
  const html = entries.find((entry) => entry.type === "text/html" && entry.quality > 0);
  if (!html) return false;
  const json = entries.find((entry) => entry.type === "application/json" && entry.quality > 0);
  return !json || html.quality > json.quality || (html.quality === json.quality && html.index < json.index);
}

// The callback is reached by a top-level browser navigation (Discord
// redirects the user's tab here), so failure responses must be readable
// HTML with a way back to the sign-in screen -- a JSON body would be
// rendered raw by the browser with no path to the password fallback the
// message text offers (see rfc-console-auth.md).
// Only the setup flow, which the Owner started, still uses this directly with
// its own text. Every page a visitor who is not signed in can reach goes
// through signedOutPage() below, so one place decides the wording (#1785).
// The Owner's own Discord setup flow is the one place a page may say what to do in the Console's own words:
// it is reached from a session that proved to be the Owner, so it is not a signed-out page.
function ownerSetupErrorPage(res, status, message, title) {
  return html(res, status, oauthErrorPage(message, title));
}

function oauthErrorPage(message, title = "Discord Could Not Connect", ref = "") {
  return renderSignInErrorPage(message, title, ref);
}

// What the Owner's Settings page shows about sign-in faults visitors cannot be
// told about: the faults that hold now, and the recent reference codes (a
// visitor reports a code, the Owner finds its detail in the log and the audit).
async function signInFaultNotices() {
  const conditions = [];
  try {
    await secondFactor.isConfigured();
  } catch (err) {
    conditions.push({ kind: secondFactorFailureReason(err), text: secondFactorOperatorDetail(err) });
  }
  if (config.discordOAuthConfigured && !discordOAuthSoftDisabledInProcess) {
    if (handoff.misconfigured) conditions.push({ kind: "handoff_misconfigured", text: HANDOFF_MISCONFIGURED_OPERATOR });
    else if (!handoff.enabled && roleMappingUnsound()) conditions.push({ kind: "role_mapping_unsound", text: roleMappingOperatorText() });
  }
  return {
    heading: "Sign-in problems visitors are not told about",
    recentLabel: "Reference codes shown to visitors recently (the audit log holds each one with its detail; the console log holds it too when the fault has detail for an administrator; a fault repeated within a minute shows the same code):",
    conditions,
    recent: recentReferences()
  };
}

// The page for a visitor who is not signed in: the public text of `kind`
// (SIGNED_OUT_PAGES), a reference code, and a row in the audit log under that
// code. `operator` is the detail an administrator needs (identifiers, setting
// names, steps): it goes to the audit row and the console log with the same
// code, and to the Owner's Settings page, never to the page.
const signedOutFaultThrottle = createFaultThrottle();
function signedOutPage(req, res, status, kind, reasonText, operatorText = "", extra = {}, headers = {}) {
  const page = SIGNED_OUT_PAGES[kind];
  // A rate-limited visitor has nothing to report and no row is written for it
  // (a row per refused request would let a flood grow the audit file).
  if (kind === "tooMany") return html(res, status, renderSignInErrorPage(page.message, page.title), headers);
  const reason = safeLogText(reasonText, 120);
  const operator = safeLogText(operatorText, 600);
  const route = new URL(req.url || "", "http://localhost").pathname;
  // The first visit of a fault each minute writes the audit row, the console
  // log line and the Settings entry. A visit after it in the same minute is
  // counted, shows the same code, and writes nothing: a flood of visitors to a
  // broken sign-in cannot grow the audit file, fill the log or push other codes
  // out of the Settings list. The next row says how many visits it stands for.
  const visit = signedOutFaultThrottle.visit(`${kind}:${reason}`);
  let ref = visit.ref;
  if (visit.logged) {
    ref = newReferenceCode();
    visit.commit(ref);
    audit(config, sanitizedUrl(req, route), "auth.signed-out-page", { ok: false, kind, reason, ref, status, ...extra, ...(operator ? { operator } : {}), ...(visit.suppressed ? { suppressed: visit.suppressed } : {}) });
    if (operator) console.warn(`[sign-in ${ref}] ${reason}: ${operator}`);
    rememberReference({ ref, kind, reason });
  }
  return html(res, status, renderSignInErrorPage(page.message, page.title, ref), headers);
}

// html/sessionCookieValue: local helpers for the OAuth callback route,
// which needs to set two cookies in one response (the session cookie AND
// clearOAuthStateCookie) and render raw HTML error pages -- neither
// need is shared with any other route. auth.js's exported html()/
// sessionCookieValue() were removed upstream (fix 6dc988ab, "preserve
// opaque sessions") since upstream has no route that needs them; kept
// here, scoped to server.js, mirroring setSessionCookie()'s own cookie
// string exactly, rather than re-adding them to auth.js's public surface
// for this one caller.
function html(res, status, body, headers = {}) {
  res.writeHead(status, withSecurityHeaders({ "content-type": "text/html; charset=utf-8", ...headers }));
  // host-view: fixed (OAuth error page text built from constants)
  res.end(body);
}

function sessionCookieValue(session, config = {}, { maxAgeSeconds = 43200 } = {}) {
  const secure = config.secureCookies ? "; Secure" : "";
  return `asc_session=${encodeURIComponent(session.cookie)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secure}`;
}

async function handleOAuthCallback(req, res) {
  const url = new URL(req.url || "", "http://localhost");
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  const cookieState = parseCookies(req.headers.cookie || "").get(OAUTH_STATE_COOKIE) || "";
  const rateKey = loginRateLimitKey(req);
  const rate = oauthCallbackRateLimiter.check(rateKey);
  if (!rate.allowed) {
    auditRefusal(req, "auth.oauth.callback", "rate_limited", { path: "/api/auth/discord/callback", status: 429 });
    return signedOutPage(req, res, 429, "tooMany", "rate_limited", "", {}, { "retry-after": String(rate.retryAfterSeconds) });
  }
  const consumed = oauthPendingStates.consume(state, cookieState);
  // Silent (prompt=none) outcome handling. When Discord cannot satisfy a
  // prompt=none attempt without user interaction it redirects back with
  // ?error=login_required|consent_required|interaction_required and NO code --
  // that is not a failure, it just means "show your UI once". Retry the SAME
  // flow INTERACTIVELY (no prompt=none), preserving purpose + owner sessionId.
  // A valid consumed state is required so a third party cannot drive the retry;
  // the interactive attempt can never itself return these errors, so there is
  // no loop. Any OTHER error (access_denied, unexpected code) fails LOUDLY.
  const oauthError = url.searchParams.get("error") || "";
  if (oauthError && consumed.ok) {
    if (["login_required", "consent_required", "interaction_required"].includes(oauthError)) {
      // owner must be threaded through the retry too: every
      // other issue() call site attributes its state to a client key so a
      // flood can only ever evict its OWN pending states; omitting it here
      // pooled every silent-auth retry -- the common path, since /start
      // always tries prompt=none first -- into a shared, unattributed
      // bucket, defeating that per-owner eviction guarantee for the one
      // call site nearly every real sign-in passes through.
      // Purpose "setup" must retry against the
      // SAME application /start used (readDiscordSetupApplication(), which
      // can be a just-saved-but-not-yet-restarted credential set, not the
      // boot-time config.discordOAuth*), and must re-carry applicationVersion
      // so the one-application binding (checked above and in
      // discordSetupFinalize) still holds on the retried attempt. Using
      // config.discordOAuth* here broke exactly the common first-run path:
      // a first-time Discord user always gets consent_required from the
      // prompt=none attempt, so this retry branch is not an edge case for
      // setup, it is the normal path.
      const isSetupRetry = consumed.purpose === "setup";
      const retryApplication = isSetupRetry ? readDiscordSetupApplication() : null;
      const retry = oauthPendingStates.issue(undefined, { purpose: consumed.purpose, sessionId: consumed.sessionId, owner: rateKey, applicationVersion: consumed.applicationVersion });
      if (!retry) return signedOutPage(req, res, 429, "tooMany", "pending_states_full");
      res.setHeader("Set-Cookie", oauthStateCookie(retry.state));
      audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: false, reason: `silent_${oauthError}`, retry: "interactive", purpose: consumed.purpose });
      res.writeHead(302, { Location: buildAuthorizeUrl({
        clientId: isSetupRetry ? retryApplication.clientId : config.discordOAuthClientId,
        redirectUri: isSetupRetry ? retryApplication.redirectUri : config.discordOAuthRedirectUri,
        state: retry.state,
        codeChallenge: retry.challenge
      }) });
      res.end();
      return;
    }
    oauthCallbackRateLimiter.recordFailure(rateKey);
    // `?error=` is chosen by whoever opens the URL: a fixed set of codes, anything else is "other".
    const oauthReason = oauthErrorReason(oauthError);
    return signedOutPage(req, res, 403, oauthError === "access_denied" ? "cancelled" : "incomplete", oauthReason);
  }
  // A half-configured handoff is refused outright: the operator
  // demonstrably intended handoff-authoritative auth, so silently
  // degrading to the static bootstrap allowlist would reopen the exact
  // stale-allowlist fail-open that handoff-authoritative auth exists to close.
  // Password sign-in is unaffected.
  //
  // Both checks are skipped for a setup-purpose callback:
  // the wizard's whole point is to let an owner FIX a misconfigured handoff
  // or an unsound role mapping, and the setup branch below never resolves a
  // tier from either -- it only captures identity for the owner session.
  // Gating it behind these checks locked the operator out of the one UI
  // built to repair exactly this state, forcing a hand-edit of .env instead.
  // The /start route already gets this right (its setup-mode branch returns
  // before these checks); this makes the callback consistent with it.
  //
  // !consumed.ok is checked FIRST, before the handoff/role-mapping checks
  // below: those checks would otherwise run even for a request that
  // never started a real OAuth flow at all (no/invalid state, no cookie), so
  // an anonymous caller would receive the specific "bot handoff is only partially
  // configured" or "role mapping is unsound" page instead of the generic
  // invalid/expired message -- disclosing this console's misconfiguration
  // state to a caller with no valid pending state to act on.
  if (!consumed.ok) {
    oauthCallbackRateLimiter.recordFailure(rateKey);
    audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: false, reason: consumed.reason });
    return signedOutPage(req, res, 400, "incomplete", consumed.reason || "invalid_state");
  }
  const isSetupCallback = consumed.purpose === "setup";
  const application = isSetupCallback ? readDiscordSetupApplication() : {
    clientId: config.discordOAuthClientId, clientSecret: config.discordOAuthClientSecret,
    redirectUri: config.discordOAuthRedirectUri
  };
  if (isSetupCallback && (!application.ready || (consumed.applicationVersion && consumed.applicationVersion !== application.version))) {
    oauthCallbackRateLimiter.recordFailure(rateKey);
    audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: false, reason: "application_changed" });
    return signedOutPage(req, res, 400, "incomplete", "application_changed", "The Discord application settings changed while the setup sign-in was in progress. Start Discord setup again.");
  }
  if (!isSetupCallback && handoff.misconfigured) {
    oauthCallbackRateLimiter.recordFailure(rateKey);
    audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: false, reason: "handoff_misconfigured" });
    return handoffMisconfiguredPage(req, res);
  }
  // With a configured handoff, the bot is the tier source and owner
  // bootstrap is not required. Without one, bootstrap is the only
  // possible tier source, so its being disabled is an early deny. A working
  // handoff's own role mapping (if any legacy env vars remain) is ignored
  // entirely per .env.example, so it must not be gated by this check either
  // (mirrors the /start route).
  if (!isSetupCallback && !handoff.enabled && roleMappingUnsound()) {
    oauthCallbackRateLimiter.recordFailure(rateKey);
    audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: false, reason: "role_mapping_unsound" });
    return roleMappingUnsoundPage(req, res);
  }
  if (consumed.purpose !== "setup" && !discordTierSourceConfigured()) {
    oauthCallbackRateLimiter.recordFailure(rateKey);
    audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: false, reason: "no_tier_source" });
    return signedOutPage(req, res, 403, "unavailable", "no_tier_source", NO_TIER_SOURCE_OPERATOR);
  }
  let token;
  let identity;
  try {
    token = await exchangeDiscordAuthCode({
      code,
      redirectUri: application.redirectUri,
      clientId: application.clientId,
      clientSecret: application.clientSecret,
      codeVerifier: consumed.verifier,
      apiBaseUrl: config.discordOAuthApiBaseUrl
    });
    identity = await fetchDiscordIdentity({ accessToken: token.access_token, homeGuildId: config.discordHomeGuildId, apiBaseUrl: config.discordOAuthApiBaseUrl });
  } catch (error) {
    oauthCallbackRateLimiter.recordFailure(rateKey);
    const failure = oauthCallbackFailure(error, { setup: isSetupCallback });
    audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", {
      ok: false, reason: failure.reason,
      upstreamStatus: error.upstreamStatus,
      upstreamOperation: error.upstreamOperation
    });
    // A setup failure is reached with the one-time state and cookie the Owner's own /start issued (the
    // Owner's session is not re-read here), so it keeps its steps; every other failure is a visitor who
    // is not signed in.
    if (isSetupCallback) return ownerSetupErrorPage(res, failure.status, failure.message, failure.title);
    return signedOutPage(req, res, failure.status, failure.kind, failure.reason, failure.operator);
  }
  if (consumed.purpose === "setup") {
    // Setup mode: no tier, no session. Hand the operator's identity and guild
    // list (with owner flags) to the owner session that started the flow, then
    // return to the wizard. If that session is gone, the wizard simply restarts.
    const captured = {
      userId: identity.userId, username: identity.username, mfaEnabled: identity.mfaEnabled,
      // Only servers this person OWNS. Owner tier is derived from ownership and
      // finalize refuses any other server, so the rest are noise -- and the
      // console has no reason to hold a list of every guild the operator is in.
      guilds: identity.guilds.filter((g) => g.owner), capturedAt: Date.now(), applicationVersion: consumed.applicationVersion
    };
    const ownerSession = consumed.sessionId ? auth.readSessionById(consumed.sessionId) : null;
    if (!ownerSession) {
      // Every OTHER failure branch in this function calls
      // oauthCallbackRateLimiter.recordFailure(), so this one must too: repeated
      // hits of this specific failure mode count toward the same limiter every
      // sibling denial contributes to.
      oauthCallbackRateLimiter.recordFailure(rateKey);
      audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: false, purpose: "setup", reason: "owner_session_gone" });
      return signedOutPage(req, res, 403, "incomplete", "owner_session_gone", "The Owner's console session ended while Discord was authorizing setup. Sign in with the Console password and start Discord setup again.");
    }
    // The session that started the round-trip must still be an owner session:
    // its tier could have changed since /start, and only an owner may receive this.
    // This page is reached when that session is not the Owner's any more; it shows fixed text only.
    if ((ownerSession.tier || "owner") !== "owner" || SETUP_SCOPES.has(ownerSession.scope)) {
      oauthCallbackRateLimiter.recordFailure(rateKey);
      audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: false, purpose: "setup", reason: "owner_session_not_owner" });
      return ownerSetupErrorPage(res, 403, "Only the console owner can set up Discord sign-in. Sign in as the owner and start Discord setup again.", "Not Allowed");
    }
    ownerSession.pendingDiscordSetup = captured; // readSessionById returns the live object, so this sticks
    audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: true, purpose: "setup", userId: identity.userId, guilds: identity.guilds.length });
    res.setHeader("Set-Cookie", [clearOAuthStateCookie()]);
    return oauthRedirect(res, "/?discordSetup=done");
  }
  const resolved = await resolveOAuthTier(identity);
  if (!resolved.tier) {
    oauthCallbackRateLimiter.recordFailure(rateKey);
    if (resolved.source === "handoff") {
      // The reason code is recorded for forensics/debugging only; the
      // response deliberately does not distinguish outage from an
      // explicit deny, but does point an operator at the real
      // remediation (see rfc-console-auth.md). The denied userId is a
      // public Discord snowflake, included so a bad_signature or
      // user_mismatch row identifies the subject, not just a remote IP.
      audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.handoff-denied", { ok: false, reason: resolved.reason, userId: identity.userId });
      return signedOutPage(req, res, 403, "incomplete", `handoff_${resolved.reason || "denied"}`);
    }
    if (resolved.reason === "mfa_required") {
      // The account would have been granted `deniedTier`; recorded so an
      // operator can see who is being turned away by the 2FA gate.
      audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: false, reason: "mfa_required", userId: identity.userId, deniedTier: resolved.deniedTier });
      return signedOutPage(req, res, 403, "twoFactor", "mfa_required", "", { deniedTier: resolved.deniedTier });
    }
    audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: false, reason: "not_authorized", userId: identity.userId });
    return signedOutPage(req, res, 403, "notAuthorized", "not_authorized");
  }
  // Re-check disable/forget state ONE MORE TIME, immediately before minting a
  // session. The route-dispatch
  // gate above (`/api/auth/discord/callback`'s entry check) only reflects
  // discordOAuthSoftDisabledInProcess as of the moment THIS request first
  // arrived -- everything between that gate and here (the rate limiter, the
  // handoff/role-mapping checks, and above all the two real network round
  // trips in exchangeDiscordAuthCode()/fetchDiscordIdentity()) can take long
  // enough for a concurrent Disable or Forget to complete in between. Without
  // this second check, a callback that was already in flight when Disable/
  // Forget was requested could still reach here and issue a real owner/admin/
  // moderator/player session AFTER the operator had already been told
  // Discord sign-in was off -- exactly the race this check closes.
  // Checked the same way the public /api/auth/state route does: the in-process
  // flag, not just the boot-time-stale config value.
  if (config.discordOAuthDisabled || discordOAuthSoftDisabledInProcess) {
    oauthCallbackRateLimiter.recordFailure(rateKey);
    audit(config, sanitizedUrl(req, "/api/auth/discord/callback"), "auth.oauth.callback", { ok: false, reason: "disabled_in_flight", userId: identity.userId });
    return signedOutPage(req, res, 403, "unavailable", "disabled_in_flight");
  }
  // A successful Discord sign-in relieves this client's OAuth rate-limit
  // bucket (symmetric with the password-login route), so transient denials
  // during the flow do not linger against a user who ultimately succeeds.
  oauthCallbackRateLimiter.recordSuccess(rateKey);
  const session = auth.makeSession({ tier: resolved.tier, userId: identity.userId, username: identity.username, displayName: identity.displayName, guildId: config.discordHomeGuildId });
  sessionRevalidator.remember(session.id, token.access_token);
  res.setHeader("Set-Cookie", [sessionCookieValue(session, config), clearOAuthStateCookie()]);
  // Every other branch of this callback (failure or denial) audits userId, so
  // the success row does too: a granted session must be attributable to who
  // actually signed in. username and source are recorded for the same reason
  // every failure branch names what it can (deniedTier, reason).
  audit(config, sanitizedUrl(req, "/api/auth/discord/callback", session), "auth.oauth.callback", { ok: true, tier: resolved.tier, userId: identity.userId, username: identity.username, source: resolved.source });
  return oauthRedirect(res, "/");
}

function applyMutationRateLimit(req, res, scope) {
  const sessionId = req.authSession?.id || "anonymous";
  const remoteIp = (req.socket?.remoteAddress || "unknown").replace(/^::ffff:/, "");
  const key = `${scope}:${sessionId}:${remoteIp}`;
  const limit = mutationRateLimiter.check(key);
  if (!limit.allowed) {
    auditRefusal(req, "request.refused", "rate_limited", { status: 429, extra: { scope } });
    json(res, 429, { error: `Too many admin changes. Wait ${limit.retryAfterSeconds}s, then try again.` }, { "retry-after": String(limit.retryAfterSeconds) });
    return false;
  }
  mutationRateLimiter.record(key);
  return true;
}
