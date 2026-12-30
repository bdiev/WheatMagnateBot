package dev.onfocus.addon.modules;

import dev.onfocus.addon.explore.ChunkGrid;
import dev.onfocus.addon.explore.CoveragePlanner;
import dev.onfocus.addon.explore.SectorPlanner;
import dev.onfocus.addon.explore.CoveragePlanner.Area;
import dev.onfocus.addon.explore.CoveragePlanner.Segment;
import dev.onfocus.addon.explore.WaypointFollower.Point;
import meteordevelopment.meteorclient.settings.*;
import net.minecraft.client.MinecraftClient;
import net.minecraft.util.math.ChunkPos;
import net.minecraft.util.math.MathHelper;

import java.util.List;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;

/** Area Explorer after the sweep: waiting for the map to catch up, then going over the chunks that were missed. */
final class ExplorerCleanup {
    private final MinecraftClient mc = MinecraftClient.getInstance();
    private final AreaExplorer explorer;

    ExplorerCleanup(AreaExplorer explorer) {
        this.explorer = explorer;
    }

    /** Time the map gets to draw the last chunks after a pass, before gaps are looked for. */
    static final int SETTLE_TICKS = 100;
    static final int SETTLE_TICKS_NO_MAP = 20;
    static final int CLEANUP_BATCH_SIZE = 256;
    boolean sectorEarlyReadDone;

    // Cleanup

    /**
     * After a pass: head for the nearest chunk still blank - where the cleanup most likely starts -
     * while the map catches up, then read it again.
     */
    void startSettle() {
        if (advanceConfirmedSector()) return;
        if (explorer.sectors != null && explorer.sectors.missing(explorer::confirmedChunk) == 0) {
            explorer.phase = AreaExplorer.Phase.SWEEP;
            explorer.planSweep();
            return;
        }
        explorer.reportWork.diagnosticSnapshot("before-settle", true);
        explorer.reportWork.diagnostic("settle-start", "sweep or cleanup route exhausted");
        explorer.onStrip = false;
        if (explorer.scan != null) explorer.scan.cancel(); // a read still going from before; a fresh one comes after the wait
        explorer.scan = null;
        explorer.phase = AreaExplorer.Phase.SETTLE;
        explorer.phaseTicks = 0;
        sectorEarlyReadDone = false;

        ChunkPos p = mc.player.getChunkPos();
        Area settleArea = explorer.planningArea();
        int bestX = Math.floorDiv(settleArea.minCX() + settleArea.maxCX(), 2), bestZ = Math.floorDiv(settleArea.minCZ() + settleArea.maxCZ(), 2);
        long bestDist = Long.MAX_VALUE;
        for (int cx = settleArea.minCX(); cx <= settleArea.maxCX(); cx++) {
            for (int cz = settleArea.minCZ(); cz <= settleArea.maxCZ(); cz++) {
                if (explorer.explored.contains(ChunkPos.toLong(cx, cz)) || isWithheld(cx, cz)) continue;
                long d = (long) (cx - p.x) * (cx - p.x) + (long) (cz - p.z) * (cz - p.z);
                if (d < bestDist) {
                    bestDist = d;
                    bestX = cx;
                    bestZ = cz;
                }
            }
        }
        if (explorer.sectors != null) {
            Area inner = SectorPlanner.flightArea(settleArea, explorer.reach);
            bestX = MathHelper.clamp(bestX, inner.minCX(), inner.maxCX());
            bestZ = MathHelper.clamp(bestZ, inner.minCZ(), inner.maxCZ());
        }
        explorer.follower.setRoute(List.of(new Point(AreaExplorer.blockCentre(bestX), AreaExplorer.blockCentre(bestZ), false)), mc.player.getX(), mc.player.getZ());
        explorer.reportWork.diagnostic("settle-target", "nearest unconfirmed chunk selected");
    }

    void tickSettle() {
        if (explorer.sectors != null && explorer.sectors.missing(explorer::confirmedChunk) == 0) {
            startSettle();
            return;
        }
        if (explorer.pendingCleanup != null) {
            applyPlannedCleanup();
            return;
        }
        double arrive = explorer.arriveBlocks();
        explorer.updateFollower(arrive);
        holdAtSettlePoint(arrive);
        explorer.phaseTicks++;
        if (explorer.scan == null) {
            int wait = explorer.readsMap() ? SETTLE_TICKS : SETTLE_TICKS_NO_MAP;
            if (explorer.sectors != null && !sectorEarlyReadDone) wait = SETTLE_TICKS_NO_MAP;
            if (explorer.phaseTicks < wait) return;
            if (!explorer.readsMap()) {
                planCleanup();
                return;
            }
            explorer.scan = explorer.newScan();
            return;
        }

        boolean done = explorer.scan.tick(explorer::onRegionRead);
        if (!done && explorer.phaseTicks < SETTLE_TICKS + AreaExplorer.SCAN_TIMEOUT_TICKS) return;
        explorer.reportWork.diagnostic("settle-map-read", done ? "complete" : "timed out; remaining regions=" + explorer.scan.pendingRegions());
        explorer.scan.cancel();
        explorer.scan = null;
        if (explorer.sectors != null) {
            if (explorer.sectors.missing(explorer::confirmedChunk) == 0) {
                startSettle();
                return;
            }
            sectorEarlyReadDone = true;
            // An early read can confirm completion after one second. Real gaps still get
            // the original settling time and a final fresh read before consuming cleanup.
            if (explorer.phaseTicks < SETTLE_TICKS) return;
        }
        planCleanup();
    }

    /** Confirmed coverage can arrive during settling; no fixed wait or cleanup is needed then. */
    boolean advanceConfirmedSector() {
        if (explorer.sectors == null || !explorer.sectors.canAdvance(explorer::confirmedChunk, explorer.playerChunkX(), explorer.playerChunkZ())) return false;
        if (explorer.scan != null) explorer.scan.cancel();
        explorer.scan = null;
        if (explorer.pendingCleanup != null) explorer.pendingCleanup.cancel(false);
        explorer.pendingCleanup = null;
        if (!explorer.sectorTour.prepareSector()) return true;
        explorer.phase = AreaExplorer.Phase.SWEEP;
        explorer.phaseTicks = 0;
        explorer.planSweep();
        return true;
    }

    /**
     * The wait and the map read take seconds, and the elytra keeps flying the last heading: past the
     * settle point it once went some 600 blocks straight out of the area. Circle back to it instead,
     * once out of the arrive distance, so it isn't "reached" again on every tick.
     */
    void holdAtSettlePoint(double arrive) {
        if (!explorer.follower.isDone()) return;
        Point hold = explorer.follower.previous();
        if (hold == null) {
            // Nothing flown to yet (a restored run): hold where we are, kept inside the area
            Area holdArea = explorer.sectors != null ? SectorPlanner.flightArea(explorer.planningArea(), explorer.reach) : explorer.area;
            hold = new Point(AreaExplorer.blockCentre(MathHelper.clamp(AreaExplorer.chunk(mc.player.getX()), holdArea.minCX(), holdArea.maxCX())),
                AreaExplorer.blockCentre(MathHelper.clamp(AreaExplorer.chunk(mc.player.getZ()), holdArea.minCZ(), holdArea.maxCZ())), false);
        } else if (Math.hypot(hold.x() - mc.player.getX(), hold.z() - mc.player.getZ()) <= arrive) {
            return;
        }
        explorer.follower.setRoute(List.of(hold), mc.player.getX(), mc.player.getZ());
    }

    void planCleanup() {
        explorer.reportWork.diagnosticSnapshot("before-cleanup", true);
        if (explorer.sectors != null) {
            if (explorer.sectors.missing(explorer::confirmedChunk) == 0) {
                startSettle();
                return;
            }
            int before = explorer.sectors.currentIndex();
            if (!explorer.sectorTour.prepareSector()) return;
            if (before != explorer.sectors.currentIndex()) {
                explorer.phase = AreaExplorer.Phase.SWEEP;
                explorer.planSweep();
                return;
            }
            Area sector = explorer.sectors.current();
            if (explorer.cleanupPass >= explorer.cleanupPasses.get()
                || !explorer.planGrid(false).hasOpenRect(sector.minCX(), sector.minCZ(), sector.maxCX(), sector.maxCZ())) {
                if (explorer.unfinishedSector.get() == AreaExplorer.UnfinishedSector.Defer) {
                    explorer.sectorTour.deferSector();
                    return;
                }
                explorer.sectorBlocked = true;
                explorer.warning("Sector %d/%d remains unfinished: %d chunks unconfirmed. Paused; press the bind to retry this sector.",
                    explorer.sectors.visited() + 1, explorer.sectors.total(), explorer.sectors.missing(explorer::confirmedChunk));
                explorer.setPaused(true);
                return;
            }
            // The sector's own route left gaps: the swath was wider than the server really loads
            if (explorer.cleanupPass == 0 && explorer.sectorWorked) {
                explorer.sectorWorked = false;
                int was = explorer.reach;
                if (explorer.sectorSwath.swept(true)) {
                    explorer.sectorTour.applySectorSwath();
                    AreaExplorer.log("Sectors: the route left %d chunks blank with a swath of %d, falling back to %d",
                        explorer.sectors.missing(explorer::confirmedChunk), was, explorer.reach);
                }
            }
        }
        long missing = explorer.area.total() - explorer.explored.size();
        // The ones the server won't send aren't worth another pass
        if (explorer.sectors == null && (missing - (explorer.withheld != null ? explorer.withheld.size() : 0) <= 0 || explorer.cleanupPass >= explorer.cleanupPasses.get())) {
            explorer.finish();
            return;
        }
        explorer.cleanupPass++;

        // Spots are passed within the arrive distance, so each one covers that much less
        explorer.cleanupRadius = explorer.sectors != null ? explorer.reach : CoveragePlanner.cleanupRadius(explorer.reach, explorer.cleanupArriveBlocks());
        long started = System.nanoTime();
        ChunkGrid done = explorer.planGrid(false).copy();
        int generation = ++explorer.planGeneration;
        Area planArea = explorer.planningArea();
        int planRadius = explorer.cleanupRadius;
        boolean sectorCleanup = explorer.sectors != null;
        Area nextSector = sectorCleanup ? explorer.sectors.next(explorer::confirmedChunk, explorer.playerChunkX(), explorer.playerChunkZ()) : null;
        double fromX = explorer.playerChunkX(), fromZ = explorer.playerChunkZ();
        explorer.pendingCleanup = CompletableFuture.supplyAsync(() -> {
            long planStarted = System.nanoTime();
            List<Segment> spots = sectorCleanup ? SectorPlanner.cleanup(planArea, planRadius, done, fromX, fromZ, nextSector)
                : CoveragePlanner.cleanup(planArea, planRadius, done, fromX, fromZ);
            double tail = 0;
            for (int i = 1; i < spots.size(); i++) tail += Math.hypot(
                spots.get(i).x1() - spots.get(i - 1).x1(), spots.get(i).z1() - spots.get(i - 1).z1()) * 16;
            return new AreaExplorer.PlannedCleanup(generation, spots, tail, System.nanoTime() - planStarted);
        }, AreaExplorer.PLANNER);
        explorer.phase = AreaExplorer.Phase.SETTLE;
        explorer.reportWork.diagnostic("cleanup-plan-start", "background cleanup planning");
        explorer.reportWork.notePlan("preparing cleanup snapshot", System.nanoTime() - started);
    }

    void applyPlannedCleanup() {
        if (!explorer.pendingCleanup.isDone()) return;
        CompletableFuture<AreaExplorer.PlannedCleanup> future = explorer.pendingCleanup;
        explorer.pendingCleanup = null;
        AreaExplorer.PlannedCleanup planned;
        try {
            planned = future.join();
        } catch (CompletionException | CancellationException e) {
            AreaExplorer.FILE_LOG.error("Planning the cleanup in the background failed", e);
            explorer.cleanupPass--; // retry preparation without consuming a completed pass
            explorer.phaseTicks = 0;
            return;
        }
        if (planned.generation() != explorer.planGeneration) return;
        long started = System.nanoTime();
        explorer.cleanupPlan = planned.spots();
        explorer.cleanupIndex = 0;
        explorer.cleanupTailBlocks = planned.tailBlocks();
        if (explorer.cleanupPlan.isEmpty()) {
            startSettle();
            return;
        }
        explorer.phase = AreaExplorer.Phase.CLEANUP;
        installCleanupBatch();
        explorer.reportWork.notePlan("installing cleanup batch", System.nanoTime() - started);
        long missing = explorer.sectors != null ? explorer.sectors.missing(explorer::confirmedChunk) : explorer.area.total() - explorer.explored.size();
        AreaExplorer.log("Cleanup pass %d planned: %d spots, radius %d, %.0f blocks, in %d ms in the background",
            explorer.cleanupPass, explorer.cleanupPlan.size(), explorer.cleanupRadius, explorer.sweepBlocksLeft(), planned.nanos() / 1_000_000);
        explorer.reportWork.diagnostic("cleanup-plan-ready", "background plan ready; bounded waypoint batches");

        int eta = explorer.estimateWork.etaSeconds();
        String text = "%s: (highlight)%d(default) chunks still blank, picking them up at (highlight)%d(default) spots%s.".formatted(
            explorer.cleanupPass == 1 ? "Sweep done" : "Cleanup pass " + explorer.cleanupPass, missing, explorer.cleanupPlan.size(),
            eta < 0 ? "" : (explorer.sectors != null ? ", about (highlight)%s(default) left for the whole selection" : ", about (highlight)%s(default)").formatted(AreaExplorer.formatDuration(eta)));
        // Once a sector with sectors: routine, unlike the one sweep of a whole selection
        if (explorer.sectors != null) explorer.progress("%s", text);
        else explorer.report("%s", text);
        explorer.siteWork.siteEvent("info", "phase", text);
    }

    void installCleanupBatch() {
        int end = Math.min(explorer.cleanupPlan.size(), explorer.cleanupIndex + CLEANUP_BATCH_SIZE);
        // The uninstalled tail starts at the final point of this batch. The joining leg is
        // transferred into follower.remainingDistance when the next batch is installed.
        for (int i = Math.max(1, explorer.cleanupIndex); i < end; i++) explorer.cleanupTailBlocks -= Math.hypot(
            explorer.cleanupPlan.get(i).x1() - explorer.cleanupPlan.get(i - 1).x1(),
            explorer.cleanupPlan.get(i).z1() - explorer.cleanupPlan.get(i - 1).z1()) * 16;
        explorer.cleanupTailBlocks = Math.max(0, explorer.cleanupTailBlocks);
        explorer.setRoute(explorer.cleanupPlan.subList(explorer.cleanupIndex, end));
        explorer.cleanupIndex = end;
    }

    void tickCleanup() {
        if (explorer.sectors != null && explorer.sectors.missing(explorer::confirmedChunk) == 0) {
            startSettle();
            return;
        }
        explorer.updateFollower(explorer.cleanupArriveBlocks());
        // Check before steering on every tick: at 64 blocks/s a one-second delay can
        // send us several chunks back towards a spot that the map has already filled.
        // Bound both the number of skips and the work between checks on the game thread.
        long skipStarted = System.nanoTime();
        for (int skipped = 0; skipped < 32 && !explorer.follower.isDone()
            && System.nanoTime() - skipStarted < 2_000_000; skipped++) {
            if (spotHasOpen(explorer.follower.current())) break;
            explorer.reportWork.diagnostic("cleanup-skip", "target footprint already explored");
            explorer.follower.skip(mc.player.getX(), mc.player.getZ());
        }
        if (explorer.follower.isDone()) {
            if (explorer.cleanupIndex < explorer.cleanupPlan.size()) installCleanupBatch();
            else {
                explorer.cleanupPlan = List.of();
                explorer.cleanupTailBlocks = 0;
                startSettle();
            }
        }
    }

    boolean spotHasOpen(Point spot) {
        int x = AreaExplorer.chunk(spot.x()), z = AreaExplorer.chunk(spot.z());
        Area spotArea = explorer.planningArea();
        for (int cx = Math.max(spotArea.minCX(), x - explorer.cleanupRadius); cx <= Math.min(spotArea.maxCX(), x + explorer.cleanupRadius); cx++) {
            for (int cz = Math.max(spotArea.minCZ(), z - explorer.cleanupRadius); cz <= Math.min(spotArea.maxCZ(), z + explorer.cleanupRadius); cz++) {
                if (!explorer.explored.contains(ChunkPos.toLong(cx, cz)) && !isWithheld(cx, cz)) return true;
            }
        }
        return false;
    }

    boolean isWithheld(int cx, int cz) {
        return explorer.withheld != null && explorer.withheld.test(cx, cz);
    }
}
