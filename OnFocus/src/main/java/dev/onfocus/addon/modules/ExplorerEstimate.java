package dev.onfocus.addon.modules;

import dev.onfocus.addon.explore.CoveragePlanner.Area;
import meteordevelopment.meteorclient.settings.*;
import meteordevelopment.meteorclient.systems.modules.Modules;
import net.minecraft.client.MinecraftClient;
import net.minecraft.world.World;

import java.util.Map;

/** Area Explorer's estimates: how fast it flies and how long the rest will take. */
final class ExplorerEstimate {
    private final MinecraftClient mc = MinecraftClient.getInstance();
    private final AreaExplorer explorer;

    ExplorerEstimate(AreaExplorer explorer) {
        this.explorer = explorer;
    }

    static final double SPEED_SMOOTHING = 0.05;
    /** Flight a run needs behind it before its average speed is trusted for estimates. */
    static final int RUN_SPEED_MIN_TICKS = 20 * 20;

    // Estimate

    void tickEstimate() {
        double x = mc.player.getX(), z = mc.player.getZ();
        double moved = Math.hypot(x - explorer.lastX, z - explorer.lastZ);
        explorer.lastX = x;
        explorer.lastZ = z;
        // Ignore teleports / rubberbands
        if (moved >= 50) return;
        explorer.speed += (moved * 20 - explorer.speed) * SPEED_SMOOTHING;

        if (explorer.phase == AreaExplorer.Phase.SCAN || explorer.paused) return;
        explorer.activeTicks++;
        explorer.flightDistance += moved;

        if (explorer.phase == AreaExplorer.Phase.SPIRAL || explorer.activeTicks % 20 != 0) return;
        int percent = explorer.percent();
        if (percent >= explorer.nextProgressReport && explorer.nextProgressReport < 100) {
            int eta = etaSeconds();
            String text = "(highlight)%d%%(default) %s%s.".formatted(percent, explorer.rescan ? "rescanned" : "explored",
                eta < 0 ? "" : ", about (highlight)%s(default) left in this pass".formatted(AreaExplorer.formatDuration(eta)));
            explorer.report("%s", text);
            explorer.siteWork.siteEvent("info", "progress", text);
            while (explorer.nextProgressReport <= percent) explorer.nextProgressReport += 25;
        }
    }

    /** The set flight speed; without one, the current speed, or the last flight's average while we aren't moving yet. */
    double expectedSpeed() {
        if (explorer.flightSpeed.get() > 0) return explorer.flightSpeed.get();
        return explorer.speed >= AreaExplorer.MIN_KNOWN_SPEED ? explorer.speed : explorer.lastFlightSpeed;
    }

    /**
     * Speed for an estimate made before cruising (on starting, on resuming): the run's own average
     * once it has flown a while - right after a pause or a rejoin the current speed says nothing.
     */
    double estimateSpeed() {
        if (explorer.flightSpeed.get() > 0) return explorer.flightSpeed.get();
        if (explorer.activeTicks >= RUN_SPEED_MIN_TICKS) {
            double average = explorer.flightDistance * 20 / explorer.activeTicks;
            if (average >= AreaExplorer.MIN_KNOWN_SPEED) return average;
        }
        return expectedSpeed();
    }

    /** Remaining active work as shown: steadied so it counts down instead of jumping; -1 if unknown. */
    int etaSeconds() {
        int steady = explorer.shownEta.secondsLeft();
        return steady >= 0 || mc.player == null ? steady : etaSeconds(estimateSpeed());
    }

    int etaSeconds(double speed) {
        return etaSeconds(speed, mc.player == null ? explorer.leftX : mc.player.getX(),
            mc.player == null ? explorer.leftZ : mc.player.getZ());
    }

    int etaSeconds(double speed, double x, double z) {
        if (explorer.phase == AreaExplorer.Phase.SPIRAL) return explorer.spiralEtaSeconds(speed);
        if (explorer.sectors != null && explorer.area != null && (explorer.phase == AreaExplorer.Phase.SWEEP || explorer.phase == AreaExplorer.Phase.SETTLE || explorer.phase == AreaExplorer.Phase.CLEANUP)) {
            // Fitted on whole sectors once a few are done; the rolling coverage rate until then
            double fitted = explorer.sectorEta.secondsLeft(explorer.sectorWork());
            if (fitted >= 0) return (int) Math.min(Integer.MAX_VALUE, Math.round(fitted));
            return explorer.coverageEta.secondsLeft(Math.max(0, explorer.area.total() - explorer.explored.size()));
        }
        if (explorer.area == null || explorer.scan != null || (explorer.phase != AreaExplorer.Phase.SWEEP && explorer.phase != AreaExplorer.Phase.CLEANUP)) return -1;
        long missing = Math.max(0, explorer.area.total() - explorer.explored.size());
        if (missing == 0) return 0;
        if (explorer.coverageEta.chunksPerSecond() == 0) return -1;
        int measured = explorer.coverageEta.secondsLeft(missing);
        // Loops are replanned as they go, so their route says little: go by coverage. A planned
        // sweep knows its route, and coverage per minute swings with every turn and covered leg.
        if (explorer.phase == AreaExplorer.Phase.SWEEP && explorer.contour() && measured >= 0) return measured;
        if (speed < AreaExplorer.MIN_KNOWN_SPEED) return measured;
        int route = (int) Math.min(Integer.MAX_VALUE, Math.ceil(explorer.sweepBlocksLeft(x, z) / speed));
        if (explorer.phase == AreaExplorer.Phase.SWEEP) return route;
        // Cleanup includes the actual spot route; its slower observed coverage can extend it.
        return measured >= 0 ? Math.max(route, measured) : route;
    }

    /** "about 1h 20m left, 64% explored" for the chat on resuming, or what's keeping the estimate back. */
    String timeLeftText() {
        double speed = estimateSpeed();
        if (explorer.phase == AreaExplorer.Phase.SPIRAL) {
            if (explorer.spiralMaxRadius.get() <= 0) return "no spiral-max-radius set, so it goes on until you stop it.";
            int eta = explorer.spiralEtaSeconds(speed);
            if (eta < 0) return "time left shows once you're flying.";
            return "about (highlight)%s(default) left to (highlight)%s(default) out.".formatted(AreaExplorer.formatDuration(eta), AreaExplorer.formatBlocks(explorer.spiralMaxRadius.get()));
        }
        if (explorer.sectors != null && explorer.phase != AreaExplorer.Phase.SCAN) {
            int eta = etaSeconds(speed);
            return eta < 0 ? "(highlight)%d%%(default) explored - estimating the whole selection after 30 seconds of sector work.".formatted(explorer.percent())
                : "about (highlight)%s(default) left for the whole selection, (highlight)%d%%(default) explored.".formatted(AreaExplorer.formatDuration(eta), explorer.percent());
        }
        if (explorer.phase == AreaExplorer.Phase.SCAN || explorer.scan != null) return "reading the World Map - time left shows once the map read finishes.";
        if (explorer.phase == AreaExplorer.Phase.SETTLE) return "(highlight)%d%%(default) explored, checking the map for gaps - the cleanup time shows next.".formatted(explorer.percent());
        int eta = etaSeconds(speed);
        if (eta < 0) return "(highlight)%d%%(default) explored - waiting for enough flight and coverage progress to estimate time left.".formatted(explorer.percent());
        String rest = explorer.phase == AreaExplorer.Phase.SWEEP ? " plus cleanup"
            : explorer.cleanupPass < explorer.cleanupPasses.get() ? " for this cleanup pass" : "";
        return "about (highlight)%s(default) left%s, (highlight)%d%%(default) explored.".formatted(AreaExplorer.formatDuration(eta), rest, explorer.percent());
    }

    void reportEstimate() {
        if (explorer.scan != null) {
            explorer.report("Reading the World Map - time estimate will show once the map read finishes.");
            return;
        }
        double blocks = explorer.sweepBlocksLeft();
        double speed = estimateSpeed();
        int eta = etaSeconds(speed);
        if (eta < 0) {
            if (explorer.sectors != null) {
                explorer.report("Sectors: estimating time for the whole selection after 30 seconds of sector work, including checks and cleanup.");
                return;
            }
            explorer.report("Sweep route: (highlight)%s(default) - time estimate will show up once you're flying.", AreaExplorer.formatBlocks((int) blocks));
            return;
        }
        if (explorer.sectors != null) explorer.report("Sectors: about (highlight)%s(default) left for the whole selection, including checks and cleanup.", AreaExplorer.formatDuration(eta));
        else explorer.report("Sweep route: (highlight)%s(default), about (highlight)%s(default) at (highlight)%d(default) blocks/s, plus cleanup.",
            AreaExplorer.formatBlocks((int) blocks), AreaExplorer.formatDuration(eta), Math.round(speed));

        ElytraKeeper keeper = Modules.get().get(ElytraKeeper.class);
        int elytraSeconds = keeper.flightSecondsLeft();
        if (elytraSeconds >= 0 && elytraSeconds < eta && !Modules.get().get(ElytraControl.class).savesDurability()) {
            // Measured: how they've really worn in flight; otherwise the formula, which elytra fly modes can be far off
            if (keeper.wearLearned()) {
                explorer.warning("Your elytras last about (highlight)%s(default) by how they've worn in flight (%s) - not enough for the whole area.",
                    AreaExplorer.formatDuration(elytraSeconds), keeper.wearText());
            } else {
                explorer.warning("Your elytras last about (highlight)%s(default) by the formula (1 durability a second) - not enough for the whole area. The real figure is learned after 10 minutes of flight.",
                    AreaExplorer.formatDuration(elytraSeconds));
            }
        }
    }
}
