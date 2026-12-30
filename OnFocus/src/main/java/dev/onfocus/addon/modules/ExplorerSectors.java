package dev.onfocus.addon.modules;

import dev.onfocus.addon.explore.DeferredChunks;
import dev.onfocus.addon.explore.WithheldChunks;
import dev.onfocus.addon.explore.SectorReach;
import dev.onfocus.addon.explore.SectorTraversal;
import dev.onfocus.addon.explore.SectorPlanner;
import dev.onfocus.addon.explore.CoveragePlanner.Area;
import net.minecraft.client.MinecraftClient;
import meteordevelopment.meteorclient.settings.*;

/** Area Explorer flying an area sector by sector: which one is on, when it is finished or put off. */
final class ExplorerSectors {
    private final MinecraftClient mc = MinecraftClient.getInstance();
    private final AreaExplorer explorer;

    ExplorerSectors(AreaExplorer explorer) {
        this.explorer = explorer;
    }

    long sectorStartMissing;

    boolean prepareSector() {
        if (explorer.sectors == null) return true;
        int before = explorer.sectors.currentIndex();
        while (explorer.sectors.advance(explorer::confirmedChunk, explorer.playerChunkX(), explorer.playerChunkZ())) {
            sectorFinished();
            explorer.cleanupPass = 0;
        }
        if (explorer.sectors.current() == null) {
            explorer.finish();
            return false;
        }
        if (before != explorer.sectors.currentIndex()) {
            enteredSector();
            reportSector();
        }
        return true;
    }

    /** New runs use the world-aligned grid: the same sectors whatever rectangle is selected. */
    SectorTraversal newSectors() {
        return new SectorTraversal(explorer.area, explorer.sectorSize.get(), true, explorer.playerChunkX(), explorer.playerChunkZ());
    }

    /** Called with {@link #reach} holding the swath expected from the view distance or learned before. */
    void startSectorSwath() {
        if (explorer.restoredSwath != null) explorer.sectorSwath.restore(explorer.restoredSwath[0], explorer.restoredSwath[1], explorer.sectorReachSetting.get());
        else explorer.sectorSwath.start(explorer.reach, explorer.sectorReachSetting.get());
        explorer.restoredSwath = null;
        applySectorSwath();
        int fitted = SectorPlanner.fittedSize(explorer.sectors.size(), explorer.reach);
        AreaExplorer.log("Sectors: swath %d chunks to each side (%s), strips %d chunks apart%s", explorer.reach,
            explorer.sectorSwath.auto() ? "auto, at most " + explorer.sectorSwath.ceiling() : "fixed", SectorPlanner.spacing(explorer.reach),
            fitted == explorer.sectors.size() ? "" : "; sector-size %d would fit whole strips without overlap".formatted(fitted));
    }

    void applySectorSwath() {
        explorer.reach = explorer.sectorSwath.current();
        explorer.pendingReach.clear();
        if (explorer.sectors != null) explorer.sectors.setReach(explorer.reach);
    }

    /** The sector just left was finished: learn from it for the swath and the estimate. */
    void sectorFinished() {
        if (explorer.sectorWorked && explorer.cleanupPass == 0 && explorer.sectorSwath.swept(false)) {
            applySectorSwath();
            AreaExplorer.log("Sectors: %d sectors in a row without gaps, swath widened to %d chunks", SectorReach.CLEAN_TO_WIDEN, explorer.reach);
        }
        if (explorer.sectorTimed >= 0) explorer.sectorEta.finished(explorer.sectorTicks / 20.0, sectorStartMissing);
        explorer.sectorTimed = -1;
    }

    /** A new current sector: start timing it, and give a deferred one a fresh unavailable-chunk budget. */
    void enteredSector() {
        explorer.sectorWorked = false;
        explorer.sectorWork = null;
        explorer.sectorGapsNanos = 0;
        if (explorer.sectors == null || explorer.sectors.current() == null) return;
        explorer.sectorTimed = explorer.sectors.currentIndex();
        explorer.sectorTicks = 0;
        sectorStartMissing = explorer.sectors.missing(explorer::confirmedChunk);
        if (explorer.sectors.state(explorer.sectors.currentIndex()) == SectorTraversal.State.DEFERRED) {
            explorer.withheld = new WithheldChunks(explorer.area);
            explorer.flownOver = new DeferredChunks(explorer.area);
        }
    }

    void reportSector() {
        Area sector = explorer.sectors.current();
        boolean retry = explorer.sectors.state(explorer.sectors.currentIndex()) == SectorTraversal.State.DEFERRED;
        explorer.progress("%s (highlight)%d/%d(default): %dx%d chunks at X %d..%d, Z %d..%d; %d unconfirmed.",
            explorer.sectors.transit() ? "Mapped transit sector" : retry ? "Retrying deferred sector" : "Sector",
            Math.min(explorer.sectors.visited() + 1, explorer.sectors.total()), explorer.sectors.total(), sector.width(), sector.depth(),
            sector.minCX() * 16, sector.maxCX() * 16 + 15, sector.minCZ() * 16, sector.maxCZ() * 16 + 15, explorer.sectors.missing(explorer::confirmedChunk));
    }

    /**
     * The sector is still blank after its cleanup passes: carry on elsewhere and come back to it
     * once, after every other sector; a second failure skips it. Pause mode waits for the bind instead.
     */
    void deferSector() {
        int index = explorer.sectors.currentIndex();
        Area sector = explorer.sectors.current();
        long left = explorer.sectors.missing(explorer::confirmedChunk);
        if (explorer.pendingCleanup != null) explorer.pendingCleanup.cancel(false);
        explorer.pendingCleanup = null;
        if (explorer.scan != null) explorer.scan.cancel();
        explorer.scan = null;
        explorer.stripWork.endStrip(false);
        boolean more = explorer.sectors.defer(explorer::confirmedChunk, explorer.playerChunkX(), explorer.playerChunkZ());
        boolean skipped = explorer.sectors.state(index) == SectorTraversal.State.SKIPPED;
        explorer.warning("Sector at X %d..%d, Z %d..%d %s: %d chunks never confirmed.",
            sector.minCX() * 16, sector.maxCX() * 16 + 15, sector.minCZ() * 16, sector.maxCZ() * 16 + 15,
            skipped ? "skipped after its retry" : "deferred - retried after every other sector", left);
        explorer.sectorTimed = -1;
        explorer.cleanupPass = 0;
        if (!more) {
            explorer.finish();
            return;
        }
        enteredSector();
        reportSector();
        explorer.phase = AreaExplorer.Phase.SWEEP;
        explorer.phaseTicks = 0;
        explorer.planSweep();
        explorer.sessionWork.saveSession();
    }
}
