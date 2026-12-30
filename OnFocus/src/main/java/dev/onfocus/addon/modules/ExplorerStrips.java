package dev.onfocus.addon.modules;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.onfocus.addon.explore.WithheldChunks;
import dev.onfocus.addon.explore.FreshChunks;
import dev.onfocus.addon.explore.ReachStability;
import dev.onfocus.addon.explore.CoveragePlanner.Area;
import dev.onfocus.addon.explore.WaypointFollower.Point;
import dev.onfocus.addon.xaero.XaeroMappedChunkScan;
import it.unimi.dsi.fastutil.ints.IntArrayList;
import meteordevelopment.meteorclient.settings.*;
import net.minecraft.client.MinecraftClient;
import net.minecraft.util.math.ChunkPos;

/** Area Explorer's strips: flying one, measuring how wide a swath it really explored, and spacing the next by it. */
final class ExplorerStrips {
    private final MinecraftClient mc = MinecraftClient.getInstance();
    private final AreaExplorer explorer;

    ExplorerStrips(AreaExplorer explorer) {
        this.explorer = explorer;
    }

    /** Chunks behind the player left out of that, as the map may not have caught up there yet... */
    static final int REACH_SAMPLE_BEHIND = 12;
    /** ...or more at speed: the seconds the map may take to draw the outer chunks. */
    static final double MAP_LAG_SECONDS = 5;
    /** Rows of a strip measured before a width is trusted. */
    static final int MIN_REACH_SAMPLES = 16;
    int stripV, stripStartU, stripEndU, stripSide;
    String stripMeasureNote = "", swathStats = "";

    void beginStrip() {
        Point from = explorer.follower.previous(), to = explorer.follower.current();
        int x1 = AreaExplorer.chunk(from.x()), z1 = AreaExplorer.chunk(from.z()), x2 = AreaExplorer.chunk(to.x()), z2 = AreaExplorer.chunk(to.z());
        explorer.stripAlongX = z1 == z2;
        stripV = explorer.stripAlongX ? z1 : x1;
        stripStartU = explorer.stripAlongX ? x1 : z1;
        stripEndU = explorer.stripAlongX ? x2 : z2;
        explorer.onStrip = true;
        explorer.measureTicks = 0;
        explorer.stripPath.clear();
        explorer.stripNumber++;
        explorer.stripStartTicks = explorer.activeTicks;
        stripMeasureNote = explorer.readsMap() ? "not measured" : explorer.rescan ? "measured from the chunks loaded" : "no map to measure on";

        // The side with more blank ground is the one this strip's width shows on
        stripSide = 0;
        explorer.stripPre.clear();
        if (!explorer.readsMap()) {
            logStripStart();
            return;
        }
        int lo = Math.min(stripStartU, stripEndU), hi = Math.max(stripStartU, stripEndU);
        int plus = 0, minus = 0;
        for (int u = lo; u <= hi; u++) {
            for (int k = 1; k <= 2 * explorer.reach; k++) {
                if (inArea(u, stripV + k) && !explorer.explored.contains(stripKey(u, stripV + k))) plus++;
                if (inArea(u, stripV - k) && !explorer.explored.contains(stripKey(u, stripV - k))) minus++;
            }
        }
        if (plus == 0 && minus == 0) {
            stripMeasureNote = "no blank ground beside it to measure on";
            logStripStart();
            return;
        }
        stripSide = plus >= minus ? 1 : -1;
        // From a bit behind the line too: the player may fly off it to the other side
        for (int u = lo; u <= hi; u++) {
            for (int k = -4; k <= AreaExplorer.MAX_MEASURED_RADIUS + 4 && inArea(u, stripV + stripSide * k); k++) {
                long key = stripKey(u, stripV + stripSide * k);
                if (explorer.explored.contains(key)) explorer.stripPre.add(key);
            }
        }
        logStripStart();
    }

    void logStripStart() {
        AreaExplorer.log("Strip %d: %d chunks along %s at %s %d, swath %d, blank side %s", explorer.stripNumber, Math.abs(stripEndU - stripStartU) + 1,
            explorer.stripAlongX ? "X" : "Z", explorer.stripAlongX ? "chunk Z" : "chunk X", stripV, explorer.reach, stripSide == 0 ? "none" : stripSide > 0 ? "+" : "-");
    }

    /** Logs the current strip's progress; coverage is recorded from actual loaded chunks. */
    void endStrip(boolean complete) {
        if (!explorer.onStrip) return;
        explorer.onStrip = false;
        int to = stripEndU;
        if (!complete) {
            int dir = Integer.signum(stripEndU - stripStartU);
            double x = mc.player == null ? explorer.leftX : mc.player.getX();
            double z = mc.player == null ? explorer.leftZ : mc.player.getZ();
            int pu = AreaExplorer.chunk(explorer.stripAlongX ? x : z);
            if ((pu - stripStartU) * dir <= 0) {
                AreaExplorer.log("Strip %d left before getting onto it", explorer.stripNumber);
                return; // not started on it yet
            }
            if ((pu - stripEndU) * dir < 0) to = pu;
        }
        double seconds = (explorer.activeTicks - explorer.stripStartTicks) / 20.0;
        int flown = Math.abs(to - stripStartU) + 1;
        AreaExplorer.log("Strip %d %s: %d of %d chunks in %.0f s (%.0f blocks/s), %s", explorer.stripNumber, complete ? "done" : "cut short", flown,
            Math.abs(stripEndU - stripStartU) + 1, seconds, seconds > 0 ? flown * 16 / seconds : 0, stripMeasureNote);
        if (complete) strikeUnsentAlongStrip();
    }

    /**
     * Rescan: the chunks the finished strip was planned to cover that still didn't come get a strike.
     * The planner counts a strip's ends as covering a swath further on, so those count too.
     */
    void strikeUnsentAlongStrip() {
        if (!explorer.rescan || explorer.withheld == null || explorer.area == null) return;
        int lo = Math.min(stripStartU, stripEndU) - explorer.reach, hi = Math.max(stripStartU, stripEndU) + explorer.reach;
        int gaveUp = 0;
        var cm = mc.world.getChunkManager();
        for (int u = lo; u <= hi; u++) {
            for (int v = stripV - explorer.reach; v <= stripV + explorer.reach; v++) {
                int cx = explorer.stripAlongX ? u : v, cz = explorer.stripAlongX ? v : u;
                if (!explorer.area.contains(cx, cz) || explorer.explored.contains(ChunkPos.toLong(cx, cz))) continue;
                // Came in since the last check: counted as rescanned on the next one
                if (cm.isChunkLoaded(cx, cz)) continue;
                if (explorer.withheld.missedStrip(cx, cz)) gaveUp++;
            }
        }
        if (gaveUp > 0) logWithheld(gaveUp, "after %d strips over them".formatted(WithheldChunks.GIVE_UP_STRIPS));
    }

    void logWithheld(int gaveUp, String how) {
        ChunkPos p = mc.player.getChunkPos();
        AreaExplorer.log("The server hasn't sent %d chunk%s near %d, %d %s - skipping %s (%d in all)", gaveUp, gaveUp == 1 ? "" : "s",
            p.x * 16 + 8, p.z * 16 + 8, how, gaveUp == 1 ? "it" : "them", explorer.withheld.size());
        explorer.reportWork.diagnostic("withheld-skip", "gave up on " + gaveUp + " chunks the server doesn't send, " + how);
    }

    /** Rescan: how often the loaded width across the strip is sampled, and how many samples make a width. */
    static final int LOADED_SAMPLE_TICKS = 20, LOADED_SAMPLES = 15;
    /** Rescan: not sampled for the first seconds of a strip, while the server still sends the rows across it. */
    static final int LOADED_SETTLE_TICKS = 100;
    final IntArrayList loadedSamples = new IntArrayList();
    final ReachStability loadedReachStability = new ReachStability();
    /** When the chunks around came, so ones left from an earlier strip don't count as loaded across this one. */
    final FreshChunks freshChunks = new FreshChunks();

    /**
     * Rescan and contours: without a measurable straight strip on blank map, the chunks
     * loaded across the strip are counted instead - on the side loading less - and the lower decile of
     * the last samples becomes the swath. Widening needs three stable windows. The server sends fewer chunks to a player flying past, and
     * may cut its view distance under load: a width learned on another day would leave gaps.
     */
    void sampleLoadedReach() {
        sampleLoadedReach(explorer.stripAlongX);
    }

    void sampleLoadedReach(boolean alongX) {
        ChunkPos p = mc.player.getChunkPos();
        var chunks = mc.world.getChunkManager();
        int plus = 0, minus = 0;
        while (plus < AreaExplorer.MAX_MEASURED_RADIUS && (alongX ? freshLoaded(p.x, p.z + plus + 1) : freshLoaded(p.x + plus + 1, p.z))) plus++;
        while (minus < AreaExplorer.MAX_MEASURED_RADIUS && (alongX ? freshLoaded(p.x, p.z - minus - 1) : freshLoaded(p.x - minus - 1, p.z))) minus++;
        loadedSamples.add(Math.min(plus, minus));
        if (loadedSamples.size() < LOADED_SAMPLES) return;
        IntArrayList sorted = new IntArrayList(loadedSamples);
        sorted.sort(null);
        // Use the lower decile: alternating loaded rings must not inflate coverage.
        int loaded = sorted.getInt(sorted.size() / 10);
        loadedSamples.clear();
        // Xaero leaves the outermost loaded ring undrawn: a strip redraws one less
        int measured = Math.max(1, explorer.xaero ? loaded - 1 : loaded);
        // Against the width already waiting for the next strip, so it isn't measured all over again
        int accepted = loadedReachStability.update(explorer.pendingReach.target(explorer.reach), measured);
        if (explorer.diagnosticLogging.get()) {
            JsonObject data = explorer.reportWork.diagnosticEvent("loaded-width");
            data.addProperty("alongX", alongX);
            data.addProperty("currentPlus", plus);
            data.addProperty("currentMinus", minus);
            data.addProperty("measuredReach", measured);
            data.addProperty("acceptedReach", accepted);
            JsonArray samples = new JsonArray();
            for (int i = 0; i < sorted.size(); i++) samples.add(sorted.getInt(i));
            data.add("sortedSamples", samples);
            explorer.diagnostics.log(data);
        }
        stripMeasureNote = "loaded %d each side, swath %d".formatted(loaded, measured);
        if (explorer.onStrip && !explorer.contour()) {
            // Flown to its end first: re-planning now would turn back off it
            if (explorer.pendingReach.offer(explorer.reach, measured, accepted)) {
                AreaExplorer.log("Loaded width in flight: %d chunks each side, swath %d -> %d from the next strip, flying this one to its end",
                    loaded, explorer.reach, accepted);
                explorer.reportWork.diagnostic("reach-pending", "old=" + explorer.reach + ", new=" + accepted + ", from the next strip");
            }
            explorer.learnedReach.put(reachKey(), explorer.pendingReach.target(explorer.reach));
            return;
        }
        if (accepted == explorer.reach) return;
        AreaExplorer.log("Loaded width in flight: %d chunks each side, swath %d -> %d", loaded, explorer.reach, accepted);
        applyReach(accepted);
    }

    /** Takes on the width measured in the middle of the strip just ended, before planning the next. */
    void takePendingReach() {
        if (explorer.sectors != null) {
            explorer.sectorTour.applySectorSwath();
            return;
        }
        int measured = explorer.pendingReach.take(explorer.reach);
        if (measured == explorer.reach) return;
        explorer.reportWork.diagnostic("reach-change", "old=" + explorer.reach + ", new=" + measured + ", measured on the strip before");
        AreaExplorer.log("Swath width %d -> %d chunks, planning the sweep for it", explorer.reach, measured);
        explorer.reach = measured;
    }

    /** Loaded and sent lately: one kept from a strip flown earlier says nothing of how far the server sends now. */
    boolean freshLoaded(int cx, int cz) {
        return mc.world.getChunkManager().isChunkLoaded(cx, cz) && freshChunks.isFresh(ChunkPos.toLong(cx, cz));
    }

    /** Counts the chunks loaded around now as just sent: on starting or resuming, before any came while watching. */
    void seedFreshChunks() {
        freshChunks.clear();
        if (mc.player == null || mc.world == null) return;
        ChunkPos p = mc.player.getChunkPos();
        var chunks = mc.world.getChunkManager();
        for (int dx = -AreaExplorer.MAX_MEASURED_RADIUS; dx <= AreaExplorer.MAX_MEASURED_RADIUS; dx++) {
            for (int dz = -AreaExplorer.MAX_MEASURED_RADIUS; dz <= AreaExplorer.MAX_MEASURED_RADIUS; dz++) {
                if (chunks.isChunkLoaded(p.x + dx, p.z + dz)) freshChunks.arrived(ChunkPos.toLong(p.x + dx, p.z + dz));
            }
        }
    }

    /**
     * Measures how wide the part of the current strip flown so far got drawn (the map has had a few
     * seconds to catch up on it), so a wrong width is caught on the very first strip.
     */
    void measureStrip() {
        if (stripSide == 0) return;
        int dir = Integer.signum(stripEndU - stripStartU);
        if (dir == 0) return;
        int pu = explorer.stripAlongX ? mc.player.getChunkPos().x : mc.player.getChunkPos().z;
        int behind = Math.max(REACH_SAMPLE_BEHIND, (int) Math.ceil(explorer.speed * MAP_LAG_SECONDS / 16));
        int flownTo = pu - dir * behind;
        if ((flownTo - stripStartU) * dir < 16) {
            // Too little flown yet. Many such strips in a row mean the width never gets checked.
            stripMeasureNote = "too short to measure (needs %d chunks flown, the last %d don't count as the map lags)".formatted(16 + behind, behind);
            return;
        }
        int measured = measureSwath(Math.min(stripStartU, flownTo), Math.max(stripStartU, flownTo));
        stripMeasureNote = measured < 0 ? "width not measured: " + swathStats : "width measured %d (%s)".formatted(measured, swathStats);
        explorer.reportWork.diagnostic("mapped-width", stripMeasureNote);
        applyReach(measured);
    }

    /**
     * Width drawn beside the current strip between u = from and u = to: the median of how many
     * chunks in a row got drawn on its blank side, counted from the row the player was actually on,
     * or -1 without enough good samples. A low percentile would plan for the spots where the map
     * lagged, putting every strip only a couple of rows past the drawn edge while the far side drew
     * twice that.
     */
    int measureSwath(int from, int to) {
        IntArrayList widths = new IntArrayList();
        int unknownSamples = 0, blankSamples = 0;
        for (int u = from; u <= to; u++) {
            if (!explorer.stripPath.containsKey(u)) continue;
            int base = explorer.stripPath.get(u);
            int k = 0;
            boolean unknown = false;
            while (k < AreaExplorer.MAX_MEASURED_RADIUS) {
                int v = base + stripSide * (k + 1);
                if (!inArea(u, v) || explorer.stripPre.contains(stripKey(u, v))) {
                    unknown = true; // hit the area edge or old ground: can't tell how far it would have reached
                    break;
                }
                int cx = explorer.stripAlongX ? u : v, cz = explorer.stripAlongX ? v : u;
                int state = XaeroMappedChunkScan.mapState(cx, cz);
                if (state == XaeroMappedChunkScan.UNKNOWN) {
                    unknown = true; // region not in memory right now, not the edge of the swath
                    break;
                }
                if (state != XaeroMappedChunkScan.MAPPED) break;
                k++;
            }
            // Zero means that spot didn't get drawn at all, not a narrow swath
            if (!unknown && k > 0) widths.add(k);
            else if (unknown) unknownSamples++;
            else blankSamples++;
        }
        if (widths.size() < MIN_REACH_SAMPLES) {
            swathStats = "only %d good samples of %d needed (%d at old ground / map not in memory, %d not drawn at all)"
                .formatted(widths.size(), MIN_REACH_SAMPLES, unknownSamples, blankSamples);
            return -1;
        }

        widths.sort(null);
        swathStats = "%d samples, lowest %d, 10%% %d, median %d, 90%% %d, highest %d; %d unknown, %d not drawn".formatted(widths.size(),
            widths.getInt(0), widths.getInt(widths.size() / 10), widths.getInt(widths.size() / 2), widths.getInt(widths.size() * 9 / 10),
            widths.getInt(widths.size() - 1), unknownSamples, blankSamples);
        // Can't draw further than the server sends; guards the spacing against any bad reading
        return Math.min(widths.getInt(widths.size() / 2), Math.max(1, explorer.radius));
    }

    /**
     * A narrower swath than planned leaves gaps, a wider one puts the strip off-centre, close to the
     * drawn edge: either way the rest of the sweep is re-planned right away.
     */
    void applyReach(int measured) {
        if (explorer.sectors != null) return;
        if (measured < 1) return;
        explorer.learnedReach.put(reachKey(), measured);
        if (measured == explorer.reach) return;

        explorer.reportWork.diagnostic("reach-change", "old=" + explorer.reach + ", new=" + measured);
        AreaExplorer.log("Swath width %d -> %d chunks, re-planning the rest of the sweep", explorer.reach, measured);
        explorer.reach = measured;
        endStrip(false);
        explorer.planSweep();
    }

    boolean inArea(int u, int v) {
        return explorer.stripAlongX ? explorer.area.contains(u, v) : explorer.area.contains(v, u);
    }

    long stripKey(int u, int v) {
        return explorer.stripAlongX ? ChunkPos.toLong(u, v) : ChunkPos.toLong(v, u);
    }

    /** Server (or singleplayer) plus dimension: what the learned swath width belongs to. */
    String reachKey() {
        var server = mc.getCurrentServerEntry();
        String where = server != null ? server.address : "singleplayer";
        return where + "|" + mc.world.getRegistryKey().getValue();
    }
}
