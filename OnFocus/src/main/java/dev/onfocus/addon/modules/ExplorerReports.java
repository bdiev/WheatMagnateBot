package dev.onfocus.addon.modules;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.onfocus.addon.explore.CoveragePlanner.Area;
import dev.onfocus.addon.explore.WaypointFollower.Point;
import dev.onfocus.addon.xaero.XaeroMappedChunkScan;
import meteordevelopment.meteorclient.settings.*;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.text.Text;
import net.minecraft.util.math.ChunkPos;

import java.lang.management.GarbageCollectorMXBean;
import java.lang.management.ManagementFactory;
import java.lang.reflect.Field;
import java.lang.reflect.Modifier;
import java.lang.reflect.RecordComponent;
import java.util.ArrayList;
import java.util.List;

/** Area Explorer's logs for tuning it: what it decided and why, what it cost, where the game stalled. */
final class ExplorerReports {
    private final MinecraftClient mc = MinecraftClient.getInstance();
    private final AreaExplorer explorer;

    ExplorerReports(AreaExplorer explorer) {
        this.explorer = explorer;
    }

    JsonObject diagnosticEvent(String event) {
        JsonObject data = new JsonObject();
        data.addProperty("event", event);
        data.addProperty("run", explorer.diagnosticRun);
        data.addProperty("sequence", ++explorer.diagnosticSequence);
        data.addProperty("tick", explorer.activeTicks);
        data.addProperty("phase", explorer.phase.name());
        data.addProperty("paused", explorer.paused);
        data.addProperty("reconnecting", explorer.reconnecting);
        data.addProperty("pattern", explorer.pattern.get().name());
        data.addProperty("mode", explorer.sectors != null ? "Sectors" : explorer.mode.get().name());
        if (explorer.sectors != null && explorer.sectors.current() != null) {
            Area sector = explorer.sectors.current();
            data.addProperty("pattern", "Strips");
            data.addProperty("sector", explorer.sectors.visited() + 1);
            data.addProperty("sectorCount", explorer.sectors.total());
            data.addProperty("sectorMinCX", sector.minCX());
            data.addProperty("sectorMinCZ", sector.minCZ());
            data.addProperty("sectorMaxCX", sector.maxCX());
            data.addProperty("sectorMaxCZ", sector.maxCZ());
            data.addProperty("sectorTransit", explorer.sectors.transit());
            Area next = explorer.sectors.plannedNext();
            if (next != null) {
                data.addProperty("nextSectorMinCX", next.minCX());
                data.addProperty("nextSectorMinCZ", next.minCZ());
                data.addProperty("nextSectorMaxCX", next.maxCX());
                data.addProperty("nextSectorMaxCZ", next.maxCZ());
            }
        }
        data.addProperty("rescan", explorer.rescan);
        data.addProperty("reach", explorer.reach);
        data.addProperty("radius", explorer.radius);
        data.addProperty("spacing", explorer.spacing());
        data.addProperty("cleanupPass", explorer.cleanupPass);
        data.addProperty("cleanupRadius", explorer.cleanupRadius);
        data.addProperty("explored", explorer.explored.size());
        double observedRate = explorer.coverageEta.chunksPerSecond();
        if (observedRate >= 0) data.addProperty("coverageChunksPerMinute", observedRate * 60);
        if (explorer.area != null) {
            data.addProperty("areaMinCX", explorer.area.minCX());
            data.addProperty("areaMinCZ", explorer.area.minCZ());
            data.addProperty("areaMaxCX", explorer.area.maxCX());
            data.addProperty("areaMaxCZ", explorer.area.maxCZ());
            data.addProperty("missing", explorer.area.total() - explorer.explored.size());
        }
        if (mc.player != null) {
            data.addProperty("x", mc.player.getX());
            data.addProperty("y", mc.player.getY());
            data.addProperty("z", mc.player.getZ());
            data.addProperty("yaw", mc.player.getYaw());
            data.addProperty("speed", explorer.speed);
            data.addProperty("velocityX", mc.player.getVelocity().x);
            data.addProperty("velocityZ", mc.player.getVelocity().z);
            data.addProperty("arriveBlocks", explorer.phase == AreaExplorer.Phase.CLEANUP ? explorer.cleanupArriveBlocks() : explorer.phase == AreaExplorer.Phase.SWEEP && explorer.contour() ? explorer.contourArriveBlocks() : explorer.arriveBlocks());
            data.addProperty("remainingBlocks", explorer.follower.remainingDistance(mc.player.getX(), mc.player.getZ()));
        }
        if (mc.world != null) data.addProperty("dimension", mc.world.getRegistryKey().getValue().toString());
        Point target = explorer.follower.current();
        if (target != null) data.add("target", diagnosticPoint(target));
        Point previous = explorer.follower.previous();
        if (previous != null) data.add("previousWaypoint", diagnosticPoint(previous));
        data.addProperty("waypointIndex", explorer.follower.pointIndex());
        data.addProperty("routePointCount", explorer.follower.pointCount());
        if (explorer.scan != null) data.addProperty("pendingMapRegions", explorer.scan.pendingRegions());
        return data;
    }

    static JsonObject diagnosticPoint(Point point) {
        JsonObject data = new JsonObject();
        data.addProperty("x", point.x());
        data.addProperty("z", point.z());
        data.addProperty("sweep", point.sweep());
        return data;
    }

    void diagnostic(String event, String reason) {
        if (!explorer.diagnosticLogging.get()) return;
        JsonObject data = diagnosticEvent(event);
        data.addProperty("reason", reason);
        explorer.diagnostics.log(data);
    }

    void diagnosticRoute(List<Point> points, String reason) {
        if (!explorer.diagnosticLogging.get()) return;
        JsonObject data = diagnosticEvent("route");
        data.addProperty("reason", reason);
        data.addProperty("pointCount", points.size());
        data.addProperty("planGeneration", explorer.planGeneration);
        data.addProperty("contourOpen", explorer.contourOpen);
        data.addProperty("idleLoops", explorer.idleLoops);
        JsonArray head = new JsonArray();
        for (int i = 0; i < Math.min(128, points.size()); i++) head.add(diagnosticPoint(points.get(i)));
        data.add("firstPoints", head);
        if (!points.isEmpty()) data.add("lastPoint", diagnosticPoint(points.getLast()));
        explorer.diagnostics.log(data);
    }

    /** Compact bit masks preserve the exact distinction between unloaded, blank and unknown map. */
    int diagnosticChunk(int cx, int cz) {
        int mask = mc.world.getChunkManager().isChunkLoaded(cx, cz) ? 1 : 0;
        if (explorer.xaero) {
            int state = XaeroMappedChunkScan.mapState(cx, cz);
            if (state == XaeroMappedChunkScan.MAPPED) mask |= 2;
            if (state == XaeroMappedChunkScan.UNKNOWN) mask |= 4;
        }
        if (explorer.explored.contains(ChunkPos.toLong(cx, cz))) mask |= 8;
        if (explorer.flownOver != null && explorer.flownOver.test(cx, cz)) mask |= 16;
        if (explorer.area.contains(cx, cz)) mask |= 32;
        return mask;
    }

    void diagnosticSnapshot(String reason, boolean wholeArea) {
        if (!explorer.diagnosticLogging.get() || explorer.area == null || mc.world == null || mc.player == null) return;
        long started = System.nanoTime();
        JsonObject data = diagnosticEvent("snapshot");
        data.addProperty("reason", reason);
        data.addProperty("chunkEventsSinceSnapshot", explorer.diagnosticChunks);
        data.addProperty("newExploredSinceSnapshot", explorer.diagnosticProgress - explorer.diagnosticLastExplored);
        data.addProperty("mapRegionsReadSinceSnapshot", explorer.diagnosticMapRegions);
        data.addProperty("newExploredFromRegionReads", explorer.diagnosticMapAdded);
        data.addProperty("readsMap", explorer.readsMap());
        data.addProperty("coverageShare", explorer.coverage == null ? 0 : explorer.coverage.coveredShare());
        explorer.diagnosticChunks = 0;
        explorer.diagnosticMapRegions = explorer.diagnosticMapAdded = 0;
        explorer.diagnosticLastExplored = explorer.diagnosticProgress;
        ChunkPos player = mc.player.getChunkPos();
        int r = Math.min(20, Math.max(8, explorer.reach + 2));
        int minX = wholeArea ? explorer.area.minCX() : player.x - r;
        int minZ = wholeArea ? explorer.area.minCZ() : player.z - r;
        int maxX = wholeArea ? explorer.area.maxCX() : player.x + r;
        int maxZ = wholeArea ? explorer.area.maxCZ() : player.z + r;
        // Global snapshots are sampled, never an unbounded scan over the selected rectangle.
        int stepX = wholeArea ? Math.max(1, (int) Math.ceil(explorer.area.width() / 64.0)) : 1;
        int stepZ = wholeArea ? Math.max(1, (int) Math.ceil(explorer.area.depth() / 64.0)) : 1;
        data.addProperty("minCX", minX);
        data.addProperty("minCZ", minZ);
        data.addProperty("stepX", stepX);
        data.addProperty("stepZ", stepZ);
        data.addProperty("wholeArea", wholeArea);
        if (wholeArea && explorer.exploredGrid != null) {
            JsonArray gaps = new JsonArray();
            for (int[] gap : explorer.exploredGrid.uncoveredSamples(128)) {
                JsonArray coordinates = new JsonArray();
                coordinates.add(gap[0]);
                coordinates.add(gap[1]);
                coordinates.add(diagnosticChunk(gap[0], gap[1]));
                gaps.add(coordinates);
            }
            data.add("firstMissingChunks", gaps);
        }
        data.addProperty("maskLegend", "1=loaded,2=mapped,4=mapUnknown,8=explored,16=deferred,32=inArea; two hex digits per chunk, rows increase Z, columns increase X");
        JsonArray rows = new JsonArray();
        int sampled = 0, deferredBlank = 0, deferredUnknown = 0, loadedBlank = 0;
        final String hex = "0123456789abcdef";
        for (int cz = minZ; cz <= maxZ; cz += stepZ) {
            StringBuilder row = new StringBuilder();
            for (int cx = minX; cx <= maxX; cx += stepX) {
                int mask = diagnosticChunk(cx, cz);
                row.append(hex.charAt(mask >>> 4)).append(hex.charAt(mask & 15));
                sampled++;
                if ((mask & 32) == 0) continue;
                if ((mask & 22) == 16) deferredBlank++;
                if ((mask & 20) == 20) deferredUnknown++;
                if ((mask & 7) == 1) loadedBlank++;
            }
            rows.add(row.toString());
        }
        data.add("chunkRows", rows);
        data.addProperty("sampled", sampled);
        data.addProperty("deferredButBlank", deferredBlank);
        data.addProperty("deferredMapUnknown", deferredUnknown);
        data.addProperty("loadedButBlank", loadedBlank);
        data.addProperty("sampleMillis", (System.nanoTime() - started) / 1_000_000.0);
        explorer.diagnostics.log(data);
    }

    // Debug log: what the module costs and how well it does, for tuning it

    /** A tick of ours taking this long shows in the game as a hitch. */
    static final long SLOW_TICK_NANOS = 20_000_000L;
    /** Time between two ticks (50 ms normally, frames drawn in between) that is a freeze of the game. */
    static final long STALL_NANOS = 300_000_000L;
    static final int STATS_INTERVAL_TICKS = 60 * 20;
    /** One chunk's scan for markers, bases and signs taking this long: dozens of chunks come in a second at speed. */
    static final long SLOW_CHUNK_SCAN_NANOS = 5_000_000L;
    long lastTickEnd;
    /** What took time in the current tick, for the slow tick line. */
    String tickWork;
    long gcMillisAtLastTick = -1;
    // Counters of the last stats interval
    int statTicks, statStripTicks, statPlans;
    long statExplored, statPlanNanos, statPlanMaxNanos;
    double statDistance, statLastX, statLastZ;

    /**
     * A long gap since our last tick ended: the game froze outside our tick (rendering, another
     * mod, garbage collection - the share of that is logged too). A freeze inside our tick is
     * logged as a slow tick instead.
     */
    void checkStall(long now) {
        long gc = gcMillis();
        if (lastTickEnd != 0 && now - lastTickEnd >= STALL_NANOS) {
            AreaExplorer.log("Game froze for %d ms between ticks, %s spent in garbage collection, screen %s, phase %s",
                (now - lastTickEnd) / 1_000_000, gcMillisAtLastTick < 0 ? "?" : (gc - gcMillisAtLastTick) + " ms",
                mc.currentScreen == null ? "none" : mc.currentScreen.getClass().getSimpleName(), explorer.phase);
        }
        gcMillisAtLastTick = gc;
    }

    static long gcMillis() {
        long total = 0;
        for (GarbageCollectorMXBean gc : ManagementFactory.getGarbageCollectorMXBeans()) total += Math.max(0, gc.getCollectionTime());
        return total;
    }

    /** Notes a plan's time for the slow tick line and the stats. */
    void notePlan(String what, long nanos) {
        statPlans++;
        statPlanNanos += nanos;
        statPlanMaxNanos = Math.max(statPlanMaxNanos, nanos);
        tickWork = "%s %d ms".formatted(what, nanos / 1_000_000);
    }

    /** Once a minute: how fast it's going, how much of the flight does any good, what planning costs. */
    void tickStats() {
        if (explorer.paused || explorer.phase == AreaExplorer.Phase.SCAN) return;
        double x = mc.player.getX(), z = mc.player.getZ();
        if (statTicks > 0) {
            double moved = Math.hypot(x - statLastX, z - statLastZ);
            if (moved < 50) statDistance += moved;
        } else {
            statExplored = explorer.explored.size();
        }
        statLastX = x;
        statLastZ = z;
        if (explorer.onStrip) statStripTicks++;
        if (++statTicks < STATS_INTERVAL_TICKS) return;

        String progress = explorer.phase == AreaExplorer.Phase.SPIRAL ? "spiral %s out".formatted(AreaExplorer.formatBlocks(explorer.spiralExtent() * 16))
            : "%d%% explored, +%d chunks".formatted(explorer.percent(), explorer.explored.size() - statExplored);
        AreaExplorer.log("Stats for the last minute: %s, %.0f blocks/s, %d%% of the time on strips, %d plans (average %d ms, longest %d ms), swath %d, spacing %d, phase %s%s",
            progress, statDistance * 20 / statTicks, statStripTicks * 100 / statTicks, statPlans,
            statPlans == 0 ? 0 : statPlanNanos / statPlans / 1_000_000, statPlanMaxNanos / 1_000_000, explorer.reach, explorer.spacing(), explorer.phase,
            explorer.scan != null ? ", %d map regions still to read".formatted(explorer.scan.pendingRegions()) : "");
        statTicks = statStripTicks = statPlans = 0;
        statPlanNanos = statPlanMaxNanos = 0;
        statDistance = 0;
    }

    /** The reason a disconnect screen shows ("Kicked for flying", "Timed out"...), found by type as its fields aren't ours to name. */
    static String disconnectReason(Screen screen) {
        try {
            List<Object> values = new ArrayList<>();
            for (Class<?> c = screen.getClass(); c != null && c != Screen.class; c = c.getSuperclass()) {
                for (Field field : c.getDeclaredFields()) {
                    if (Modifier.isStatic(field.getModifiers())) continue;
                    field.setAccessible(true);
                    Object value = field.get(screen);
                    if (value != null) values.add(value);
                }
            }
            // The disconnection info is a record holding the reason; the button label is a bare text
            for (Object value : values) {
                if (!value.getClass().isRecord()) continue;
                for (RecordComponent component : value.getClass().getRecordComponents()) {
                    var accessor = component.getAccessor();
                    accessor.setAccessible(true);
                    if (accessor.invoke(value) instanceof Text text) return text.getString();
                }
            }
            for (Object value : values) {
                if (value instanceof Text text) return text.getString();
            }
        } catch (ReflectiveOperationException | RuntimeException ignored) {
        }
        return screen.getTitle().getString();
    }
}
