package dev.onfocus.addon.modules;

import dev.onfocus.addon.explore.SessionRefresh;
import dev.onfocus.addon.explore.CoveragePlanner.Area;
import dev.onfocus.addon.explore.FindsArchive;
import dev.onfocus.addon.explore.NorthExit;
import dev.onfocus.addon.explore.SafetyRetry;
import dev.onfocus.addon.explore.SiteCommands;
import meteordevelopment.meteorclient.settings.*;
import meteordevelopment.meteorclient.systems.modules.Modules;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.screen.DisconnectedScreen;
import net.minecraft.client.gui.screen.DownloadingTerrainScreen;
import net.minecraft.client.gui.screen.NoticeScreen;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.screen.TitleScreen;
import net.minecraft.client.gui.screen.multiplayer.ConnectScreen;
import net.minecraft.client.gui.screen.multiplayer.MultiplayerScreen;
import net.minecraft.client.network.ServerAddress;
import net.minecraft.client.network.ServerInfo;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.entity.LivingEntity;
import net.minecraft.text.Text;
import net.minecraft.util.Formatting;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.Heightmap;

import java.util.ArrayList;
import java.util.List;

/** Area Explorer leaving the server when it gets dangerous and coming back, or getting back on after a kick. */
final class ExplorerReturn {
    private final MinecraftClient mc = MinecraftClient.getInstance();
    private final AreaExplorer explorer;

    ExplorerReturn(AreaExplorer explorer) {
        this.explorer = explorer;
    }

    static final int TAKEOFF_STALL_TICKS = 60;
    static final int CRUISE_Y = NorthExit.MIN_Y + 2;
    boolean takeoffInProgress;
    int takeoffWaitTicks;

    /** Back in the world, how far from where we were dropped still counts as the same spot (not a queue or a lobby). */
    static final double MAX_REJOIN_DISTANCE = 1024;
    /** Ticks back in place before steering again: chunks arrive, the elytra module gets going. */
    static final int REJOIN_SETTLE_TICKS = 60;
    /** Back in the run's dimension but far from where we were dropped: carry on from there after this long. */
    static final int REJOIN_ELSEWHERE_TICKS = 20 * 20;
    boolean warnedElsewhere;
    /** What the last disconnect screen said, for ours. */
    String reconnectReason = "";
    String reconnectAuthMessage = "";
    /**
     * Failed attempts go to the site's events only now and then: a server restart fails a dozen or
     * more in a row, and each on its own says nothing new. The first is sent, then one every this long.
     */
    static final long RECONNECT_REPORT_INTERVAL_MS = 10 * 60_000L;
    long reconnectReportedAt;
    /** When we were dropped, for how long it took to get back. */
    long leftAtMillis;

    /** Danger: leaves and stays off. */
    void queueSafetyLeave(String kind, String reason) {
        queueLeave(kind, reason, true);
    }

    /** A flight problem: leaves, and comes back after a pause if that can help. */
    void queueSafetyRetry(String kind, String reason) {
        queueLeave(kind, reason, false);
    }

    void queueLeave(String kind, String reason, boolean isFinal) {
        if (!explorer.isActive() || explorer.phase == AreaExplorer.Phase.IDLE || mc.world == null || mc.player == null) return;
        // Danger showing up before a retry has left takes its place
        if (explorer.pendingSafetyLeave != null && (explorer.pendingLeaveFinal || !isFinal)) return;
        explorer.pendingSafetyLeave = reason;
        explorer.pendingLeaveFinal = isFinal;
        var world = mc.world;
        // Finish the current packet or movement event before tearing down the client world.
        mc.send(() -> {
            if (explorer.isActive() && explorer.pendingSafetyLeave == reason && mc.world == world && mc.player != null) {
                safetyLeave(kind, reason);
            } else if (explorer.pendingSafetyLeave == reason) {
                explorer.pendingSafetyLeave = null;
            }
        });
    }

    /** Why rejoining after a flight problem would not help or could kill the player, or null to come back. */
    String noRetryReason() {
        if (!explorer.autoReconnect.get()) return "auto-reconnect is off";
        if (mc.getCurrentServerEntry() == null) return "no multiplayer server to come back to";
        if (explorer.paused) return "paused";
        if (!LivingEntity.canGlideWith(mc.player.getEquippedStack(EquipmentSlot.CHEST), EquipmentSlot.CHEST)) return "no usable elytra on";
        BlockPos pos = mc.player.getBlockPos();
        // Not loaded yet: assume ground up to the build limit
        double ground = mc.world.getChunkManager().isChunkLoaded(pos.getX() >> 4, pos.getZ() >> 4)
            ? mc.world.getTopY(Heightmap.Type.MOTION_BLOCKING, pos.getX(), pos.getZ()) : NorthExit.MIN_Y;
        if (SafetyRetry.deadlyFall(mc.player.isOnGround(), mc.player.isGliding(), mc.player.getVelocity().y, mc.player.getY(), ground)) {
            return "falling close to the ground";
        }
        return null;
    }

    void safetyLeave(String kind, String reason) {
        if (!explorer.pendingLeaveFinal) {
            String noRetry = noRetryReason();
            if (noRetry == null) {
                leaveAndRetry(reason);
                return;
            }
            reason += " (not coming back: " + noRetry + ")";
        }
        String why = "%s at X %.1f, Y %.1f, Z %.1f. Leaving with progress saved."
            .formatted(reason, mc.player.getX(), mc.player.getY(), mc.player.getZ());
        explorer.stopLogged = true;
        // Close the connection before the run's save and file cleanup.
        mc.world.disconnect();
        AreaExplorer.FILE_LOG.warn(why);
        explorer.siteWork.siteEvent("leave".equals(kind) ? "info" : "error", kind, why);
        if (explorer.phase != AreaExplorer.Phase.SPIRAL) explorer.siteWork.reportSiteCommand(SiteCommands.State.STOPPED, why, false);
        explorer.turnOff();
        mc.disconnect(new NoticeScreen(() -> mc.setScreen(new MultiplayerScreen(new TitleScreen())),
            Text.literal("Area Explorer"), Text.literal(why)));
    }

    /** Leaves over a flight problem with the run kept, and reconnects after a pause. */
    void leaveAndRetry(String reason) {
        int pause = explorer.safetyRetry.next();
        String why = "%s at X %.1f, Y %.1f, Z %.1f. Left the server, coming back in %s."
            .formatted(reason, mc.player.getX(), mc.player.getY(), mc.player.getZ(), AreaExplorer.formatDuration(pause));
        rememberRunConnection();
        mc.world.disconnect();
        AreaExplorer.FILE_LOG.warn(why);
        explorer.siteWork.siteEvent("warn", "reconnect", why);
        beginReconnect();
        explorer.retryPauseSeconds = pause;
        reconnectReason = reason;
        reconnectAuthMessage = "";
        mc.disconnect(reconnectScreen(false));
    }

    ReconnectScreen reconnectScreen(boolean invalidSession) {
        return new ReconnectScreen(this::reconnectStatus,
            () -> explorer.reconnectTicks = reconnectWaitTicks(), // connects on the next tick
            () -> mc.setScreen(new MultiplayerScreen(new TitleScreen())), // seen as leaving by hand
            invalidSession ? this::sessionRefreshed : null);
    }

    /** The pause after a flight problem goes before the first attempt; failed attempts follow at the usual pace. */
    int reconnectWaitTicks() {
        return (explorer.reconnectTries == 0 && explorer.retryPauseSeconds > 0 ? explorer.retryPauseSeconds : explorer.reconnectDelay.get()) * 20;
    }

    ElytraControl enableExplorerFlight() {
        ElytraControl flight = Modules.get().get(ElytraControl.class);
        if (!flight.isActive()) {
            flight.toggle();
            explorer.startedElytraControl = true;
        }
        return flight;
    }

    void startExplorerFlight() {
        startExplorerFlight(false);
    }

    /** Rejoined below the cutoff, it climbs back from the air too: exiting north again would only repeat itself. */
    void startExplorerFlight(boolean rejoined) {
        boolean low = mc.player.getY() < NorthExit.MIN_Y;
        if (mc.player.isGliding() && !(rejoined && low)) {
            stopExplorerTakeoff();
            return;
        }
        ElytraControl flight = enableExplorerFlight();
        if (rejoined) flight.rejoinedForExplorer();
        takeoffInProgress = true;
        explorer.takeoffPeakY = low && (rejoined || mc.player.isOnGround()) ? mc.player.getY() : Double.NaN;
        takeoffWaitTicks = 0;
    }

    void stopExplorerTakeoff() {
        takeoffInProgress = false;
        explorer.takeoffPeakY = Double.NaN;
        takeoffWaitTicks = 0;
        Modules.get().get(ElytraControl.class).stopExplorerClimb();
    }

    /** Hold the route while opening the elytra or climbing vertically from a ground launch. */
    boolean prepareExplorerFlight(double y) {
        if (y >= CRUISE_Y || y < explorer.takeoffPeakY - 2 || NorthExit.needed(y, explorer.lastSafetyY, false)) {
            explorer.takeoffPeakY = Double.NaN;
        }
        boolean climbing = !Double.isNaN(explorer.takeoffPeakY);
        boolean flying = enableExplorerFlight().takeOffForExplorer(climbing);
        if (flying && !climbing) {
            stopExplorerTakeoff();
            return false;
        }
        if (climbing && flying && y >= explorer.takeoffPeakY + 0.5) {
            explorer.takeoffPeakY = y;
            takeoffWaitTicks = 0;
        } else if (++takeoffWaitTicks >= TAKEOFF_STALL_TICKS) {
            queueSafetyRetry("error", climbing && flying ? "Climb after takeoff stalled" : "Could not open the elytra");
        }
        return true;
    }

    /** Runs even while paused or waiting for the flight to resume after a reconnect. */
    boolean checkFlightSafety() {
        if (explorer.pendingSafetyLeave != null) return true;
        if (mc.player.isDead()) return true;
        boolean burning = mc.player.isInLava() || mc.player.isOnFire();
        if (!mc.player.getAbilities().invulnerable && (burning || mc.player.getHealth() <= AreaExplorer.SAFETY_HEALTH)) {
            queueSafetyLeave("error", burning ? "Player is in lava or on fire"
                : "Health fell to %.1f".formatted(mc.player.getHealth()));
            return true;
        }

        if (explorer.reconnecting && (!mc.world.getRegistryKey().equals(explorer.leftDimension)
            || mc.currentScreen instanceof DownloadingTerrainScreen)) return false;
        double y = mc.player.getY();
        boolean canTakeOff = !explorer.paused && explorer.northExit == null && (!explorer.reconnecting || readyForRejoinFlight());
        if (canTakeOff && explorer.reconnecting && !explorer.rejoinFlightStarted) {
            startExplorerFlight(true);
            explorer.rejoinFlightStarted = true;
        }
        boolean preparing = canTakeOff && takeoffInProgress && prepareExplorerFlight(y);
        if (explorer.pendingSafetyLeave != null) return true;
        Vec3d velocity = mc.player.getVelocity();
        boolean airborne = !mc.player.isOnGround() && !mc.player.isTouchingWater()
            && (mc.player.isGliding() || mc.player.getAbilities().flying || velocity.horizontalLengthSquared() >= 0.25
                || velocity.y <= -0.35);
        boolean belowCutoff = NorthExit.needed(y, explorer.lastSafetyY, airborne);
        explorer.lastSafetyY = y;
        if (explorer.northExit == null) {
            if (!belowCutoff || preparing && !Double.isNaN(explorer.takeoffPeakY)) return preparing && !explorer.reconnecting;
            stopExplorerTakeoff();
            explorer.northExit = new NorthExit(explorer.phase == AreaExplorer.Phase.SPIRAL ? null : explorer.area, y, mc.player.getZ(),
                mc.player.getWidth() / 2.0);
            explorer.siteWork.siteEvent("warn", "warning", "Below Y=%d, exiting north".formatted(NorthExit.MIN_Y));
        }

        NorthExit.Result result = explorer.northExit.tick(y, mc.player.getZ());
        String reason = switch (result) {
            case EXITED -> "Completed the north exit";
            case LOST_ALTITUDE -> "Lost more altitude during the north exit";
            case STALLED -> "The north exit stalled";
            case FLY_NORTH -> null;
        };
        if (reason != null || mc.player.isOnGround() || mc.player.isTouchingWater()) {
            queueSafetyRetry(result == NorthExit.Result.EXITED ? "leave" : "error",
                reason != null ? reason : "Flight ended during the north exit");
        } else {
            if (!mc.player.isGliding()) enableExplorerFlight().takeOffForExplorer(false);
            float yaw = mc.player.getYaw();
            mc.player.setYaw(yaw + MathHelper.clamp(MathHelper.wrapDegrees(180 - yaw), -30, 30));
            mc.player.setPitch(-5);
            mc.options.forwardKey.setPressed(true);
        }
        return true;
    }

    boolean readyForRejoinFlight() {
        ServerInfo server = mc.getCurrentServerEntry();
        return server != null && explorer.reconnectServer != null && server.address.equalsIgnoreCase(explorer.reconnectServer.address)
            && Math.hypot(mc.player.getX() - explorer.leftX, mc.player.getZ() - explorer.leftZ) <= MAX_REJOIN_DISTANCE;
    }

    /** Leaves the server once done, with leave-on-finish. */
    void leaveServer() {
        if (!explorer.leaveOnFinish.get() || mc.world == null || mc.isInSingleplayer()) return;
        AreaExplorer.log("Leaving the server");
        explorer.siteWork.siteEvent("info", "leave", "Left the server (leave-on-finish)");
        // After this tick: other listeners of it still expect a world
        mc.send(() -> {
            if (mc.world == null) return;
            mc.world.disconnect();
            mc.disconnect(new MultiplayerScreen(new TitleScreen()));
        });
    }

    void rememberRunConnection() {
        if (mc.world == null || mc.player == null) return;
        explorer.lastRunServer = mc.getCurrentServerEntry();
        explorer.leftDimension = mc.world.getRegistryKey();
        explorer.leftX = mc.player.getX();
        explorer.leftZ = mc.player.getZ();
    }

    void stopNorthExit() {
        if (explorer.northExit == null) return;
        explorer.northExit = null;
        mc.options.forwardKey.setPressed(false);
    }

    void beginReconnect() {
        boolean again = explorer.reconnecting; // left again before carrying on
        explorer.pendingSafetyLeave = null;
        explorer.retryPauseSeconds = 0;
        stopNorthExit();
        explorer.lastSafetyY = Double.NaN;
        explorer.rejoinFlightStarted = false;
        stopExplorerTakeoff();
        explorer.reconnectServer = explorer.lastRunServer; // also used to save the run when we stop while offline
        if (!explorer.autoReconnect.get() || explorer.reconnectServer == null) {
            String why = explorer.autoReconnect.get() ? "Left the world - no multiplayer server to reconnect to" : "Left the server - auto-reconnect is off";
            explorer.siteWork.siteEvent("warn", "disconnect", why + ", stopped" + (explorer.area != null && explorer.phase != AreaExplorer.Phase.SPIRAL ? " at %d%%".formatted(explorer.percent()) : ""));
            if (explorer.phase != AreaExplorer.Phase.SPIRAL) explorer.siteWork.reportSiteCommand(SiteCommands.State.STOPPED, why, false);
            explorer.stopLogged = true;
            // The area stays selected, so turning it back on after rejoining carries on
            explorer.turnOff();
            return;
        }
        leftAtMillis = System.currentTimeMillis();

        // A kick and leaving by hand only tell apart by the next screen: tickReconnect sorts it out
        explorer.reconnecting = true;
        explorer.reconnectTicks = 0;
        explorer.reconnectTries = 0;
        explorer.rejoinTicks = explorer.elsewhereTicks = 0;
        warnedElsewhere = false;
        if (explorer.holdForward.get()) mc.options.forwardKey.setPressed(false);
        if (explorer.phase == AreaExplorer.Phase.SWEEP) explorer.stripWork.endStrip(false); // what's flown of it so far counts
        // Xaero's map closes with the connection: a read still going starts over on return
        explorer.rescanOnReturn = explorer.phase == AreaExplorer.Phase.SWEEP && (explorer.scan != null || again && explorer.rescanOnReturn);
        if (explorer.scan != null) explorer.scan.cancel();
        explorer.scan = null;
        // Should the game be closed now, it carries on next time
        explorer.sessionWork.saveSession();
        AreaExplorer.log("Disconnected from %s at %.0f, %.0f, waiting to reconnect", explorer.reconnectServer.address, explorer.leftX, explorer.leftZ);
    }

    /** A session refresh started while reconnecting is done: refreshed, the next attempt goes at once. */
    void sessionRefreshed(SessionRefresh.Result result) {
        if (!explorer.reconnecting || !(mc.currentScreen instanceof ReconnectScreen)) return;
        reconnectAuthMessage = result.message();
        AreaExplorer.log("%s", result.message());
        explorer.siteWork.siteEvent(result.refreshed() ? "info" : "warn", "reconnect", result.refreshed()
            ? "Session expired (Invalid session): %s - reconnecting".formatted(result.message())
            : "Session expired (Invalid session): %s. Trying again in %s".formatted(result.message(), AreaExplorer.formatDuration((int) (SessionRefresh.RETRY_MS / 1000))));
        if (result.refreshed()) {
            reconnectReason = "";
            explorer.reconnectTicks = reconnectWaitTicks();
        }
    }

    /** Off the server: reconnects after a kick, then waits to be back where we stopped before carrying on. */
    void tickReconnect() {
        if (mc.world == null || mc.player == null) {
            explorer.rejoinTicks = explorer.elsewhereTicks = 0;
            Screen screen = mc.currentScreen;
            // Left by hand, or backed out of the disconnect screen / a connect attempt
            if (screen instanceof TitleScreen || screen instanceof MultiplayerScreen) {
                AreaExplorer.log("Left the server - stopped exploring");
                explorer.siteWork.siteEvent("info", "stop", "Left the server by hand while reconnecting - stopped exploring");
                explorer.siteWork.reportSiteCommand(SiteCommands.State.STOPPED, "Left the server by hand while reconnecting", false);
                explorer.stopLogged = true;
                explorer.turnOff();
                return;
            }
            // The game's disconnect screen (a kick, or an attempt that failed) makes way for ours, with
            // the countdown on it. Meteor's Auto Reconnect lives on the game's screen, so it stays out of it.
            if (screen instanceof DisconnectedScreen) {
                reconnectReason = ExplorerReports.disconnectReason(screen).replace('\n', ' ').strip();
                reconnectAuthMessage = "";
                boolean invalidSession = SessionRefresh.isInvalidSession(reconnectReason);
                AreaExplorer.log("Disconnect screen: \"%s\"", reconnectReason);
                String reason = reconnectReason.isEmpty() ? "no reason given" : reconnectReason;
                if (explorer.reconnectTries == 0) explorer.siteWork.siteEvent("error", "disconnect", "Disconnected from %s: %s - %s".formatted(explorer.reconnectServer.address, reason, runProgressText()));
                else if (explorer.reconnectTries == 1 || System.currentTimeMillis() - reconnectReportedAt >= RECONNECT_REPORT_INTERVAL_MS) {
                    reconnectReportedAt = System.currentTimeMillis();
                    explorer.siteWork.siteEvent("warn", "reconnect", explorer.reconnectTries == 1
                        ? "Reconnect attempt 1 failed: %s - still trying, next update in %s".formatted(reason, AreaExplorer.formatDuration((int) (RECONNECT_REPORT_INTERVAL_MS / 1000)))
                        : "Still reconnecting: %d attempts failed, %s offline. Last reason: %s".formatted(explorer.reconnectTries,
                            AreaExplorer.formatDuration((int) ((System.currentTimeMillis() - leftAtMillis) / 1000)), reason));
                }
                explorer.reconnectTicks = 0;
                if (!invalidSession && explorer.reconnectAttempts.get() > 0 && explorer.reconnectTries >= explorer.reconnectAttempts.get()) {
                    String why = "Couldn't reconnect in %d attempts - stopped exploring. Last reason: %s".formatted(explorer.reconnectTries, reconnectReason);
                    AreaExplorer.log(why);
                    explorer.siteWork.siteEvent("error", "reconnect", why);
                    explorer.stopLogged = true;
                    explorer.turnOff();
                    mc.setScreen(new NoticeScreen(() -> mc.setScreen(new MultiplayerScreen(new TitleScreen())),
                        Text.literal("Area Explorer"), Text.literal(why)));
                    return;
                }
                mc.setScreen(reconnectScreen(invalidSession));
                return;
            }
            // Anything else is a connection under way
            if (!(screen instanceof ReconnectScreen)) {
                explorer.reconnectTicks = 0;
                return;
            }
            // Connecting while the session is being refreshed would only use the old one again
            if (SessionRefresh.running()) return;
            if (SessionRefresh.isInvalidSession(reconnectReason)) {
                SessionRefresh.start(this::sessionRefreshed);
                return;
            }
            if (++explorer.reconnectTicks < reconnectWaitTicks()) return;
            explorer.reconnectTicks = 0;
            ServerInfo server = explorer.reconnectServer;
            mc.send(() -> {
                if (!explorer.reconnecting || explorer.reconnectServer != server || mc.currentScreen != screen) return;
                explorer.reconnectTries++;
                AreaExplorer.log("Reconnecting to %s, attempt %d", server.address, explorer.reconnectTries);
                ConnectScreen.connect(new MultiplayerScreen(new TitleScreen()), mc, ServerAddress.parse(server.address), server, false, null);
            });
            return;
        }

        ServerInfo server = mc.getCurrentServerEntry();
        if (server == null || !server.address.equalsIgnoreCase(explorer.reconnectServer.address)) {
            explorer.stopLogged = true; // the warning goes to the log
            explorer.warning("Joined another server - stopped exploring.");
            explorer.turnOff();
            return;
        }
        if (mc.currentScreen instanceof DownloadingTerrainScreen) return;
        boolean sameDimension = mc.world.getRegistryKey().equals(explorer.leftDimension);
        double away = Math.hypot(mc.player.getX() - explorer.leftX, mc.player.getZ() - explorer.leftZ);
        if (!sameDimension || away > MAX_REJOIN_DISTANCE) {
            explorer.rejoinTicks = 0;
            if (!warnedElsewhere) {
                String text = sameDimension
                    ? "Back on the server, but %.0f blocks from where exploring stopped - carrying on from here in %d s, or press the bind to now.".formatted(away, REJOIN_ELSEWHERE_TICKS / 20)
                    : "Back on the server in another dimension (a queue?) - carrying on once you're back in %s.".formatted(FindsArchive.prettyName(explorer.leftDimension.getValue().getPath()));
                explorer.info("%s", text);
                explorer.siteWork.siteEvent("info", "rejoin", text);
            }
            warnedElsewhere = true;
            // Same dimension, far off: put back where the server last had us, or respawned. Waiting
            // for a spot we won't get back to by ourselves would wait for ever; the route is planned again from here.
            if (sameDimension && ++explorer.elsewhereTicks >= REJOIN_ELSEWHERE_TICKS) {
                AreaExplorer.log("Still %.0f blocks from where exploring stopped after %d s - carrying on from here", away, REJOIN_ELSEWHERE_TICKS / 20);
                resumeAfterReconnect();
            }
            return;
        }
        explorer.elsewhereTicks = 0;
        if (++explorer.rejoinTicks >= REJOIN_SETTLE_TICKS) resumeAfterReconnect();
    }

    /** The bind pressed while waiting to be back where we were dropped: carries on from here right away. */
    void carryOnHere() {
        if (mc.world == null || mc.player == null) return;
        if (!mc.world.getRegistryKey().equals(explorer.leftDimension)) {
            explorer.warning("The run is in %s - go back there first.", FindsArchive.prettyName(explorer.leftDimension.getValue().getPath()));
            return;
        }
        AreaExplorer.log("Carrying on from %.0f, %.0f by hand, %.0f blocks from where exploring stopped", mc.player.getX(), mc.player.getZ(),
            Math.hypot(mc.player.getX() - explorer.leftX, mc.player.getZ() - explorer.leftZ));
        explorer.paused = false;
        resumeAfterReconnect();
    }

    /** The reconnect screen's lines: when, why, and where the run stands. */
    List<Text> reconnectStatus() {
        List<Text> lines = new ArrayList<>();
        if (!explorer.reconnecting || explorer.reconnectServer == null) {
            lines.add(Text.literal("Stopped exploring.").formatted(Formatting.GRAY));
            return lines;
        }
        int secondsLeft = Math.max(0, (reconnectWaitTicks() - explorer.reconnectTicks + 19) / 20);
        if (SessionRefresh.isInvalidSession(reconnectReason)) {
            lines.add(Text.literal(SessionRefresh.running() ? "Microsoft sign-in in progress" : "Waiting for a fresh Microsoft session"));
            if (!reconnectAuthMessage.isEmpty() && !SessionRefresh.running()) {
                lines.add(Text.literal(reconnectAuthMessage).formatted(Formatting.YELLOW));
            }
        } else {
            lines.add(Text.literal("Reconnecting to ").append(Text.literal(explorer.reconnectServer.address).formatted(Formatting.YELLOW))
                .append(" in ").append(Text.literal(secondsLeft + " s").formatted(Formatting.YELLOW)));
        }
        int limit = explorer.reconnectAttempts.get();
        lines.add(Text.literal("Attempt %d of %s".formatted(explorer.reconnectTries + 1, limit > 0 ? String.valueOf(limit) : "no limit")).formatted(Formatting.GRAY));
        lines.add(Text.empty());
        lines.add(Text.literal("Disconnected: ").formatted(Formatting.GRAY)
            .append(Text.literal(reconnectReason.isEmpty() ? "no reason given" : reconnectReason).formatted(Formatting.RED)));
        lines.add(Text.empty());
        lines.add(Text.literal(runProgressText()));
        lines.add(Text.literal("Carries on from %.0f, %.0f once you're back there - the run and the finds file are kept.".formatted(explorer.leftX, explorer.leftZ))
            .formatted(Formatting.GRAY));
        if (explorer.signFile != null) lines.add(Text.literal("Finds so far: " + explorer.findWork.foundSummary()).formatted(Formatting.GRAY));
        return lines;
    }

    /** "47% explored, about 9h 12m left" from where we were dropped, without the player. */
    String runProgressText() {
        double speed = explorer.estimateWork.estimateSpeed();
        if (explorer.phase == AreaExplorer.Phase.SPIRAL) {
            int eta = explorer.spiralEtaSeconds(speed);
            return "Spiral %s out%s".formatted(AreaExplorer.formatBlocks(explorer.spiralExtent() * 16), eta < 0 ? "" : ", about %s left".formatted(AreaExplorer.formatDuration(eta)));
        }
        if (explorer.area == null) return "";
        String progress = "%d%% of the %dx%d chunk area explored".formatted(explorer.percent(), explorer.area.width(), explorer.area.depth());
        int eta = explorer.estimateWork.etaSeconds(speed, explorer.leftX, explorer.leftZ);
        if (eta < 0) return progress;
        return progress + ", about %s left%s".formatted(AreaExplorer.formatDuration(eta),
            explorer.phase == AreaExplorer.Phase.SWEEP ? " plus cleanup" : "");
    }

    void resumeAfterReconnect() {
        explorer.reconnecting = false;
        explorer.reconnectServer = null;
        if (!explorer.paused && !explorer.rejoinFlightStarted) startExplorerFlight(true);
        explorer.rejoinFlightStarted = false;
        explorer.lastX = mc.player.getX();
        explorer.lastZ = mc.player.getZ();
        explorer.lastFlownChunk = Long.MIN_VALUE;
        explorer.mapCheckTicks = 0;
        switch (explorer.phase) {
            case SCAN -> {
                explorer.scan = explorer.newScan();
                explorer.phaseTicks = 0;
            }
            case SWEEP -> {
                if (explorer.rescanOnReturn) explorer.scan = explorer.newScan();
                // Paused: it gets planned on resuming
                if (!explorer.paused) explorer.planSweep();
            }
            case SETTLE -> {
                explorer.phaseTicks = 0; // the map gets its time again, then is read afresh
                explorer.follower.restartLeg(mc.player.getX(), mc.player.getZ());
            }
            default -> explorer.follower.restartLeg(mc.player.getX(), mc.player.getZ());
        }
        explorer.rescanOnReturn = false;
        String back = "Back on the server after (highlight)%d(default) reconnect attempt%s - ".formatted(explorer.reconnectTries, explorer.reconnectTries == 1 ? "" : "s");
        String offline = leftAtMillis > 0 ? AreaExplorer.formatDuration((int) ((System.currentTimeMillis() - leftAtMillis) / 1000)) : "?";
        explorer.siteWork.siteEvent("success", "rejoin", "Back on the server after %d reconnect attempt%s, %s offline - %s".formatted(explorer.reconnectTries,
            explorer.reconnectTries == 1 ? "" : "s", offline, explorer.paused ? "still paused" : "carrying on"));
        // As an argument: the text has % in it
        explorer.info("%s", explorer.paused ? back + "still paused, press the bind to carry on." : back + explorer.estimateWork.timeLeftText());
        // Chunks that came in before we were back in place were skipped
        explorer.markerWork.scanLoadedChunksForMarkers();
        explorer.findWork.scanLoadedChunksForSigns();
        explorer.flightCheckTicks = AreaExplorer.FLIGHT_CHECK_TICKS;
    }
}
