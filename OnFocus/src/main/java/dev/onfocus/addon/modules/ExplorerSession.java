package dev.onfocus.addon.modules;

import dev.onfocus.addon.explore.SectorTraversal;
import dev.onfocus.addon.explore.CoveragePlanner.Area;
import dev.onfocus.addon.explore.FindsArchive;
import dev.onfocus.addon.explore.WaypointFollower.Point;
import it.unimi.dsi.fastutil.longs.LongArrayList;
import meteordevelopment.meteorclient.settings.*;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.network.ServerInfo;
import net.minecraft.nbt.NbtCompound;
import net.minecraft.nbt.NbtElement;
import net.minecraft.nbt.NbtIo;
import net.minecraft.nbt.NbtList;
import net.minecraft.nbt.NbtSizeTracker;
import net.minecraft.nbt.NbtString;
import net.minecraft.registry.Registries;
import net.minecraft.registry.RegistryKey;
import net.minecraft.util.Identifier;
import net.minecraft.util.math.BlockPos;
import net.minecraft.world.World;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.LocalTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** Area Explorer's saved run: written while flying, taken up again the next time. */
final class ExplorerSession {
    private final MinecraftClient mc = MinecraftClient.getInstance();
    private final AreaExplorer explorer;

    ExplorerSession(AreaExplorer explorer) {
        this.explorer = explorer;
    }

    /** Chunks per string in the saved file: NBT strings are limited to 64 KB. */
    static final int SESSION_STRING_PART = 16_000;

    // Saved run

    /** The server (or singleplayer world) a run is saved for, or null. */
    String sessionKey() {
        ServerInfo server = mc.getCurrentServerEntry();
        if (server == null) server = explorer.reconnectServer; // dropped and not back yet
        if (server != null) return server.address;
        if (mc.getServer() != null) return "singleplayer-" + mc.getServer().getSaveProperties().getLevelName();
        return null;
    }

    Path sessionFile() {
        String key = sessionKey();
        if (key == null) return null;
        return FabricLoader.getInstance().getGameDir().resolve("onfocus").resolve("area-explorer").resolve(AreaExplorer.fileSafe(key) + ".nbt");
    }

    boolean hasSession() {
        Path file = sessionFile();
        if (file == null) return false;
        awaitSessionFiles();
        return Files.exists(file);
    }

    void forgetSession() {
        Path file = sessionFile();
        if (file == null) return;
        // After any save still being written, or that would bring it back
        onSessionFiles(() -> {
            try {
                Files.deleteIfExists(file);
            } catch (IOException e) {
                AreaExplorer.FILE_LOG.error("Deleting the saved run failed", e);
            }
        });
    }

    static synchronized void onSessionFiles(Runnable task) {
        AreaExplorer.sessionFileWork = CompletableFuture.runAsync(task, AreaExplorer.SESSION_FILES);
    }

    /** Waits for the saved run's writes queued so far, before it's read. Only blocks right after a save. */
    static void awaitSessionFiles() {
        CompletableFuture<Void> last;
        synchronized (ExplorerSession.class) {
            last = AreaExplorer.sessionFileWork;
        }
        try {
            last.get(30, TimeUnit.SECONDS);
        } catch (ExecutionException e) {
            AreaExplorer.FILE_LOG.error("Saving the run failed", e.getCause());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (TimeoutException | CancellationException e) {
            AreaExplorer.FILE_LOG.warn("Gave up waiting for the run to be saved");
        }
    }

    /** Saves the run as it is now: the area or spiral, how far it got, and everything for the finds file. */
    void saveSession() {
        if (explorer.phase == AreaExplorer.Phase.IDLE) return;
        boolean spiral = explorer.phase == AreaExplorer.Phase.SPIRAL;
        if (!spiral && explorer.area == null) return; // done
        // The finds file gets what's waiting for it too, so it matches what's saved
        if (mc.world != null) explorer.findWork.flushFoundFile();
        explorer.siteWork.flushArchive();
        RegistryKey<World> dimension = explorer.reconnecting || mc.world == null ? explorer.leftDimension : mc.world.getRegistryKey();
        Path file = sessionFile();
        if (dimension == null || file == null) return;

        NbtCompound tag = new NbtCompound();
        tag.putString("dimension", dimension.getValue().toString());
        tag.putString("mode", spiral ? "spiral" : explorer.sectors != null ? "sectors" : "area");
        if (spiral) {
            NbtCompound s = new NbtCompound();
            s.putInt("centre-x", explorer.spiralCX);
            s.putInt("centre-z", explorer.spiralCZ);
            s.putInt("min-x", explorer.spiralMinX);
            s.putInt("max-x", explorer.spiralMaxX);
            s.putInt("min-z", explorer.spiralMinZ);
            s.putInt("max-z", explorer.spiralMaxZ);
            s.putInt("dir", explorer.spiralDir);
            s.putInt("leg-x", explorer.legCX);
            s.putInt("leg-z", explorer.legCZ);
            tag.put("spiral", s);
        } else {
            NbtCompound a = new NbtCompound();
            a.putInt("min-x", explorer.area.minCX());
            a.putInt("min-z", explorer.area.minCZ());
            a.putInt("max-x", explorer.area.maxCX());
            a.putInt("max-z", explorer.area.maxCZ());
            tag.put("area", a);
            tag.putBoolean("rescan", explorer.rescan);
            if (explorer.sectors != null) {
                tag.putInt("sector-size", explorer.sectors.size());
                tag.putInt("sector-first", explorer.sectors.first());
                tag.putInt("sector-visited", explorer.sectors.visited());
                tag.putInt("sector-current", explorer.sectors.currentIndex());
                tag.putLongArray("sector-completed", explorer.sectors.completed());
                tag.putBoolean("sector-world-grid", explorer.sectors.worldGrid());
                tag.putLongArray("sector-deferred", explorer.sectors.deferred());
                tag.putLongArray("sector-skipped", explorer.sectors.skipped());
                tag.putBoolean("sector-retrying", explorer.sectors.retrying());
                tag.putInt("sector-priority", explorer.sectors.priority());
                tag.putInt("sector-reach", explorer.sectorSwath.current());
                tag.putInt("sector-reach-ceiling", explorer.sectorSwath.ceiling());
            }
            // With the map, reading it again tells what's explored
            if (!explorer.readsMap() || explorer.sectors != null) tag.putLongArray("explored", explorer.explored.toLongArray());
            if (explorer.coverage != null) tag.putLongArray("coverage", explorer.coverage.toLongArray());
            if (explorer.territoryId != null) tag.putString("territory-id", explorer.territoryId);
            explorer.saveRunTerritory();
        }
        tag.putInt("active-ticks", explorer.activeTicks);
        tag.putDouble("flight-distance", explorer.flightDistance);
        tag.put("finds", findsTag());
        tag.putLongArray("player-placed", explorer.playerPlaced.toLongArray());
        // What the player threw or lost dying stays theirs: it lies there still after a restart
        tag.putLongArray("death-spots", explorer.deathSpots.stream().mapToLong(BlockPos::asLong).toArray());
        NbtList drops = new NbtList();
        for (UUID uuid : explorer.playerDrops) drops.add(NbtString.of(uuid.toString()));
        tag.put("player-drops", drops);

        // The tag holds copies only, so it's written off the game thread while the run goes on
        onSessionFiles(() -> {
            try {
                Files.createDirectories(file.getParent());
                Path tmp = file.resolveSibling(file.getFileName() + ".tmp");
                NbtIo.writeCompressed(tag, tmp);
                Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
            } catch (IOException e) {
                AreaExplorer.FILE_LOG.error("Saving the run failed", e);
            }
        });
    }

    /** Carries on with the run saved for this server, if there is one: true if it took over (turning the module off if it can't). */
    boolean resumeSession() {
        if (!hasSession()) return false;
        Path file = sessionFile();
        NbtCompound tag;
        try {
            tag = NbtIo.readCompressed(file, NbtSizeTracker.ofUnlimitedBytes());
        } catch (IOException e) {
            AreaExplorer.FILE_LOG.error("Reading the saved run failed", e);
            return false;
        }

        String dimension = tag.getString("dimension");
        if (!dimension.equals(mc.world.getRegistryKey().getValue().toString())) {
            explorer.error("The saved run is in (highlight)%s(default) - go there to carry on with it, or press (highlight)Forget saved run(default) in the module's settings.",
                FindsArchive.prettyName(Identifier.of(dimension).getPath()));
            explorer.turnOff();
            return true;
        }

        restoreFinds(tag.getCompound("finds"));
        explorer.playerPlaced.clear();
        explorer.playerPlaced.addAll(LongArrayList.wrap(tag.getLongArray("player-placed"))); // in one go: see start()
        explorer.deathSpots.clear();
        for (long key : tag.getLongArray("death-spots")) explorer.deathSpots.add(BlockPos.fromLong(key));
        explorer.playerDrops.clear();
        NbtList drops = tag.getList("player-drops", NbtElement.STRING_TYPE);
        for (int i = 0; i < drops.size(); i++) explorer.playerDrops.add(UUID.fromString(drops.getString(i)));
        // Taken by resetFlightState, so the run's average speed is there for the first estimate
        explorer.restoredActiveTicks = tag.getInt("active-ticks");
        explorer.restoredFlightDistance = tag.getDouble("flight-distance");
        if (tag.getString("mode").equals("spiral")) {
            if (explorer.mode.get() != AreaExplorer.Mode.Spiral) explorer.mode.set(AreaExplorer.Mode.Spiral);
            explorer.resetFlightState();
            explorer.phase = AreaExplorer.Phase.SPIRAL;
            NbtCompound s = tag.getCompound("spiral");
            explorer.spiralCX = s.getInt("centre-x");
            explorer.spiralCZ = s.getInt("centre-z");
            explorer.spiralMinX = s.getInt("min-x");
            explorer.spiralMaxX = s.getInt("max-x");
            explorer.spiralMinZ = s.getInt("min-z");
            explorer.spiralMaxZ = s.getInt("max-z");
            explorer.spiralDir = s.getInt("dir");
            explorer.legCX = s.getInt("leg-x");
            explorer.legCZ = s.getInt("leg-z");
            explorer.follower.setRoute(List.of(new Point(AreaExplorer.blockCentre(explorer.legCX), AreaExplorer.blockCentre(explorer.legCZ), true)), mc.player.getX(), mc.player.getZ());
            explorer.info("Carrying on with the saved spiral around (highlight)%d, %d(default), (highlight)%s(default) out so far - %s",
                explorer.spiralCX << 4, explorer.spiralCZ << 4, AreaExplorer.formatBlocks(explorer.spiralExtent() * 16), explorer.estimateWork.timeLeftText());
            explorer.siteWork.siteEvent("info", "start", "Carrying on with the spiral around %d, %d, %s out so far".formatted(explorer.spiralCX << 4, explorer.spiralCZ << 4, AreaExplorer.formatBlocks(explorer.spiralExtent() * 16)));
        } else {
            AreaExplorer.Mode savedMode = tag.getString("mode").equals("sectors") ? AreaExplorer.Mode.Sectors : AreaExplorer.Mode.Area;
            if (explorer.mode.get() != savedMode) explorer.mode.set(savedMode);
            NbtCompound a = tag.getCompound("area");
            explorer.area = new Area(a.getInt("min-x"), a.getInt("min-z"), a.getInt("max-x"), a.getInt("max-z"));
            explorer.sectors = savedMode == AreaExplorer.Mode.Sectors ? new SectorTraversal(explorer.area, Math.max(8, tag.getInt("sector-size")),
                tag.getInt("sector-first"), tag.getInt("sector-visited"), explorer.playerChunkX(), explorer.playerChunkZ()) : null;
            if (savedMode == AreaExplorer.Mode.Sectors && tag.contains("sector-current")) {
                explorer.sectors = new SectorTraversal(explorer.area, Math.max(8, tag.getInt("sector-size")), tag.getBoolean("sector-world-grid"),
                    explorer.playerChunkX(), explorer.playerChunkZ());
                explorer.sectors.restore(tag.getInt("sector-current"), tag.getLongArray("sector-completed"), tag.getLongArray("sector-deferred"),
                    tag.getLongArray("sector-skipped"), tag.getBoolean("sector-retrying"),
                    tag.contains("sector-priority") ? tag.getInt("sector-priority") : -1);
            }
            explorer.restoredSwath = explorer.sectors != null && tag.contains("sector-reach")
                ? new int[]{tag.getInt("sector-reach-ceiling"), tag.getInt("sector-reach")} : null;
            if (explorer.sectors != null && explorer.sectors.reanchorIfDistant(explorer.playerChunkX(), explorer.playerChunkZ())) {
                Area local = explorer.sectors.current();
                explorer.warning("The saved sector is far from your position. Resuming locally at chunk X %d..%d, Z %d..%d; confirmed coverage is kept.",
                    local.minCX(), local.maxCX(), local.minCZ(), local.maxCZ());
            }
            explorer.areaDimension = mc.world.getRegistryKey();
            explorer.rescan = tag.getBoolean("rescan");
            explorer.territoryId = tag.contains("territory-id") ? tag.getString("territory-id") : null;
            if (tag.contains("explored")) explorer.restoredExplored = tag.getLongArray("explored");
            explorer.restoredCoverage = tag.contains("coverage") ? tag.getLongArray("coverage") : null;
            explorer.info("Carrying on with the saved (highlight)%dx%d(default) chunk area%s.", explorer.area.width(), explorer.area.depth(), explorer.rescan ? " rescan" : "");
            explorer.carryingOn = true;
            try {
                explorer.start();
            } finally {
                explorer.carryingOn = false;
            }
            // Without the map the sweep is planned right away, and its estimate shown; with it, once the map's read
            if (explorer.phase == AreaExplorer.Phase.SCAN) explorer.info("Reading the World Map first - time left shows once the route is planned.");
        }
        return true;
    }

    /** Everything the finds file is written from. */
    NbtCompound findsTag() {
        NbtCompound tag = new NbtCompound();
        if (explorer.signFile != null) tag.putString("file", explorer.signFile.toString());
        if (explorer.fileBaseName != null) tag.putString("base-name", explorer.fileBaseName);
        if (explorer.fileHeader != null) putLongString(tag, "header", explorer.fileHeader);
        putLongString(tag, "signs", explorer.signLog.toString());
        putLongString(tag, "bases", explorer.baseLog.toString());
        tag.putInt("bases-found", explorer.basesFound);
        tag.putLongArray("saved-signs", explorer.savedSigns.toLongArray());

        NbtList items = new NbtList();
        for (UUID uuid : explorer.savedItems) items.add(NbtString.of(uuid.toString()));
        tag.put("saved-items", items);

        NbtCompound counts = new NbtCompound();
        explorer.itemCounts.forEach((item, n) -> counts.putInt(Registries.ITEM.getId(item).toString(), n));
        tag.put("item-counts", counts);

        NbtList found = new NbtList();
        for (AreaExplorer.FoundItem item : explorer.foundItems) {
            NbtCompound f = new NbtCompound();
            f.putString("item", Registries.ITEM.getId(item.item()).toString());
            f.putLong("pos", item.pos().asLong());
            f.putString("what", item.what());
            f.putString("time", item.time().toString());
            f.putString("details", item.details());
            found.add(f);
        }
        tag.put("found-items", found);
        return tag;
    }

    void restoreFinds(NbtCompound tag) {
        explorer.signFile = tag.contains("file") ? Path.of(tag.getString("file")) : null;
        explorer.fileBaseName = tag.contains("base-name") ? tag.getString("base-name") : null;
        explorer.fileHeader = tag.contains("header") ? getLongString(tag, "header") : null;
        explorer.signWriteFailed = false;
        explorer.signLog.setLength(0);
        explorer.signLog.append(getLongString(tag, "signs"));
        explorer.baseLog.setLength(0);
        explorer.baseLog.append(getLongString(tag, "bases"));
        explorer.basesFound = tag.getInt("bases-found");

        explorer.savedSigns.clear();
        explorer.savedSigns.addAll(LongArrayList.wrap(tag.getLongArray("saved-signs"))); // in one go: see start()
        explorer.savedItems.clear();
        NbtList items = tag.getList("saved-items", NbtElement.STRING_TYPE);
        for (int i = 0; i < items.size(); i++) explorer.savedItems.add(UUID.fromString(items.getString(i)));

        explorer.itemCounts.clear();
        NbtCompound counts = tag.getCompound("item-counts");
        for (String id : counts.getKeys()) {
            Registries.ITEM.getOptionalValue(Identifier.of(id)).ifPresent(item -> explorer.itemCounts.put(item, counts.getInt(id)));
        }
        explorer.foundItems.clear();
        NbtList found = tag.getList("found-items", NbtElement.COMPOUND_TYPE);
        for (int i = 0; i < found.size(); i++) {
            NbtCompound f = found.getCompound(i);
            Registries.ITEM.getOptionalValue(Identifier.of(f.getString("item"))).ifPresent(item -> explorer.foundItems.add(
                new AreaExplorer.FoundItem(item, BlockPos.fromLong(f.getLong("pos")), f.getString("what"), LocalTime.parse(f.getString("time")), f.getString("details"))));
        }

        if (explorer.signFile != null) explorer.report("Writing on to (highlight)%s(default).", explorer.signFile);
    }

    static void putLongString(NbtCompound tag, String key, String text) {
        NbtList parts = new NbtList();
        for (int i = 0; i < text.length(); i += SESSION_STRING_PART) {
            parts.add(NbtString.of(text.substring(i, Math.min(text.length(), i + SESSION_STRING_PART))));
        }
        tag.put(key, parts);
    }

    static String getLongString(NbtCompound tag, String key) {
        NbtList parts = tag.getList(key, NbtElement.STRING_TYPE);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < parts.size(); i++) sb.append(parts.getString(i));
        return sb.toString();
    }
}
