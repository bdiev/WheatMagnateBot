package dev.onfocus.addon.modules;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import dev.onfocus.addon.explore.CoveragePlanner.Area;
import dev.onfocus.addon.explore.FindsArchive;
import dev.onfocus.addon.explore.MarkerDeletions;
import dev.onfocus.addon.explore.ShareClient;
import dev.onfocus.addon.explore.ShareServer;
import dev.onfocus.addon.explore.SiteSync;
import dev.onfocus.addon.xaero.XaeroMapFolders;
import dev.onfocus.addon.xaero.XaeroWaypoints;
import meteordevelopment.meteorclient.settings.*;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.screen.DownloadingTerrainScreen;
import net.minecraft.client.toast.SystemToast;
import net.minecraft.client.gui.screen.multiplayer.ConnectScreen;
import net.minecraft.text.Text;
import net.minecraft.util.math.BlockPos;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import java.util.function.Function;

/** Area Explorer's sharing with the other PC, and markers taken out on one side taken out on the others. */
final class ExplorerShare {
    private final MinecraftClient mc = MinecraftClient.getInstance();
    private final AreaExplorer explorer;

    ExplorerShare(AreaExplorer explorer) {
        this.explorer = explorer;
    }

    // Sharing with the other PC

    /** Hands the share server or client where things stand: the server the game is on, the markers, the map. */
    void tickShare() {
        AreaExplorer.ShareMode mode = explorer.shareMode.get();
        String secret = explorer.shareSecret.get().trim();
        if (mode != AreaExplorer.ShareMode.Serve) AreaExplorer.SHARE_SERVER.stop();
        if (mode != AreaExplorer.ShareMode.Take) AreaExplorer.SHARE_CLIENT.stop();
        if (secret.isEmpty() || mode == AreaExplorer.ShareMode.Take && explorer.takeFrom.get().isBlank()) {
            AreaExplorer.SHARE_SERVER.stop();
            AreaExplorer.SHARE_CLIENT.stop();
            mode = AreaExplorer.ShareMode.Off;
        }
        String site = explorer.siteUrl.get().trim(), token = explorer.siteToken.get().trim();
        boolean bots = explorer.botsMap.get() && !site.isEmpty() && !token.isEmpty() && FabricLoader.getInstance().isModLoaded("xaeroworldmap");
        if (!bots) AreaExplorer.BOTS_MAP.stop();
        if (mode == AreaExplorer.ShareMode.Off && !bots) return;
        FabricLoader loader = FabricLoader.getInstance();
        boolean minimap = loader.isModLoaded("xaerominimap") || loader.isModLoaded("xaerobetterpvp");
        var entry = mc.getCurrentServerEntry();
        // Connecting counts as on it: Xaero opens the server's map as soon as the world comes
        boolean joining = mc.world == null && (mc.currentScreen instanceof ConnectScreen || mc.currentScreen instanceof DownloadingTerrainScreen);
        String server = entry != null && (mc.world != null && mc.player != null || joining) ? entry.address.toLowerCase(Locale.ROOT) : null;
        boolean waypoints = server != null && mc.world != null && minimap && XaeroWaypoints.isReady();
        XaeroMapFolders.MapWorld map = server != null && mc.world != null && loader.isModLoaded("xaeroworldmap") ? XaeroMapFolders.mapWorld() : null;
        Consumer<String> problem = problemsOf("Sharing");
        Consumer<String> info = message -> mc.execute(() -> {
            // The map is merged in the main menu, where there's no chat to read
            if (mc.world == null) {
                AreaExplorer.FILE_LOG.info(message);
                if (Notices.wanted(Notices.Kind.MapSharing)) mc.getToastManager().add(SystemToast.create(mc, SystemToast.Type.PERIODIC_NOTIFICATION,
                    Text.literal("Area Explorer"), Text.literal(message.replace("(highlight)", "").replace("(default)", ""))));
            } else {
                explorer.report("%s", message); // the log file too
            }
        });
        if (bots) {
            AreaExplorer.BOTS_MAP.update(new ShareClient.Config(site, token, server, map, Set.of(), null, null, null, null,
                mc::execute, problemsOf("Bots' map"), info, message -> AreaExplorer.FILE_LOG.info("Bots' map: " + message)));
        }
        if (mode == AreaExplorer.ShareMode.Off) return;
        if (mode == AreaExplorer.ShareMode.Serve) {
            AreaExplorer.SHARE_SERVER.update(explorer.sharePort.get(), secret, server, waypoints ? servedMarkers(server) : List.of(), map, problem, info);
        } else {
            AreaExplorer.SHARE_CLIENT.update(new ShareClient.Config(explorer.takeFrom.get().trim(), secret, server, map,
                waypoints ? XaeroWaypoints.dimensions() : Set.of(),
                dimension -> markers -> takeSharedMarkers(dimension, markers, true),
                dimension -> markers -> takeSharedMarkers(dimension, markers, false),
                this::localWaypoints,
                dimension -> locals -> removeSharedMarkers(dimension, locals),
                mc::execute, problem, info, message -> AreaExplorer.FILE_LOG.info("Sharing: " + message)));
        }
    }

    private Consumer<String> problemsOf(String what) {
        return message -> {
            AreaExplorer.FILE_LOG.warn(what + ": " + message);
            mc.execute(() -> explorer.warning("%s: %s", what, message));
        };
    }

    /**
     * Area Explorer's markers in Xaero, every dimension of this server, each with its group: the set
     * it's in, or its name tells. A colour is each PC's own: a marker from the site goes with the one it
     * was given there, not one given it here; the other PC colours the rest as it's set there.
     */
    List<ShareServer.Marker> servedMarkers(String server) {
        Set<String> groups = ExplorerMarkers.groupNames();
        String list = explorer.markerListName.get().trim().isEmpty() ? "Area Explorer" : explorer.markerListName.get().trim();
        Function<String, String> byName = explorer.markerWork.markerGroups();
        List<ShareServer.Marker> markers = new ArrayList<>();
        for (XaeroWaypoints.Saved w : XaeroWaypoints.allOnServer()) {
            boolean grouped = groups.contains(w.set());
            if (!grouped && !list.equals(w.set())) continue; // one of the player's own
            markers.add(new ShareServer.Marker(w.dimension(), grouped ? w.set() : byName.apply(w.name()), w.name(),
                w.initials() == null ? "" : w.initials(), w.x(), w.y(), w.z(),
                AreaExplorer.SITE_GROUP.equals(w.set()) ? AreaExplorer.SITE_COLORS.get(server, w.dimension(), w.x(), w.y(), w.z(), w.rgb()) : -1));
        }
        return markers;
    }

    /**
     * Puts markers from the other PC into Xaero's waypoints of a dimension here, each in its group's
     * set, coloured as set here. One there's a marker for already is left out the way exploring leaves
     * it out; a base gets the next number here, as the other PC numbers its own. Markers from the site's
     * map keep their own set and colour, and are shown. Says which waypoint here each marker is (the
     * one there already, for one left out); with {@code add} false, only that - nothing is put in. On
     * the game thread; null if Xaero has no waypoints to put them in (left the server meanwhile).
     */
    Map<ShareClient.Shared, ShareClient.Local> takeSharedMarkers(String dimension, List<ShareClient.Shared> shared, boolean add) {
        if (!XaeroWaypoints.isReady()) return null;
        List<XaeroWaypoints.Spot> spots = new ArrayList<>(XaeroWaypoints.in(dimension));
        int bases = 0;
        for (XaeroWaypoints.Spot spot : spots) {
            if (!spot.name().startsWith(AreaExplorer.BASE_PREFIX)) continue;
            try {
                bases = Math.max(bases, Integer.parseInt(spot.name().substring(AreaExplorer.BASE_PREFIX.length()).trim()));
            } catch (NumberFormatException ignored) {
            }
        }
        Map<ShareClient.Shared, ShareClient.Local> here = new HashMap<>();
        Map<String, List<XaeroWaypoints.NewWaypoint>> bySet = new LinkedHashMap<>();
        List<XaeroWaypoints.NewWaypoint> fromSite = new ArrayList<>();
        Map<String, Integer> counts = new LinkedHashMap<>();
        for (ShareClient.Shared marker : shared) {
            BlockPos pos = new BlockPos(marker.x(), marker.y(), marker.z());
            String name = marker.name(), initials = marker.initials().isBlank() ? ExplorerMarkers.initials(marker.name()) : marker.initials();
            XaeroWaypoints.Spot there = sameMarker(marker, pos, spots);
            if (there != null) {
                here.put(marker, new ShareClient.Local(there.name(), there.x(), pos.getY(), there.z()));
                continue;
            }
            if (!add) continue;
            if (AreaExplorer.SITE_GROUP.equals(marker.group())) {
                // -1: a build that doesn't say; an older one sent Xaero's ARGB, alpha and all
                fromSite.add(new XaeroWaypoints.NewWaypoint(name, initials, pos.getX(), pos.getY(), pos.getZ(), marker.rgb() == -1 ? 0xFFFFFF : marker.rgb() & 0xFFFFFF));
                counts.merge(AreaExplorer.SITE_GROUP, 1, Integer::sum);
            } else {
                if (AreaExplorer.BASES_GROUP.equals(marker.group()) || name.startsWith(AreaExplorer.BASE_PREFIX)) {
                    bases++;
                    name = AreaExplorer.BASE_PREFIX + bases;
                    initials = "B" + bases;
                }
                bySet.computeIfAbsent(explorer.markerWork.markerList(marker.group()), set -> new ArrayList<>())
                    .add(new XaeroWaypoints.NewWaypoint(name, initials, pos.getX(), pos.getY(), pos.getZ(), explorer.markerWork.groupColor(marker.group())));
                counts.merge(marker.group(), 1, Integer::sum);
            }
            spots.add(new XaeroWaypoints.Spot(name, pos.getX(), pos.getZ()));
            here.put(marker, new ShareClient.Local(name, pos.getX(), pos.getY(), pos.getZ()));
        }
        if (!add || bySet.isEmpty() && fromSite.isEmpty()) return here;
        if (!bySet.isEmpty() && !XaeroWaypoints.addAllIn(dimension, bySet, !explorer.markersEnabled.get())) return null;
        if (!fromSite.isEmpty() && !XaeroWaypoints.addAllIn(dimension, Map.of(AreaExplorer.SITE_GROUP, fromSite), false)) return null;
        StringBuilder what = new StringBuilder();
        int total = 0;
        for (var count : counts.entrySet()) {
            if (!what.isEmpty()) what.append(", ");
            what.append(count.getKey()).append(' ').append(count.getValue());
            total += count.getValue();
        }
        explorer.report("Took (highlight)%d(default) markers from the other PC into Xaero's waypoints of %s: %s.", total, FindsArchive.prettyName(dimension), what);
        return here;
    }

    /** The waypoint here a marker of the other PC's is already: the same site marker, a base near enough, or as exploring tells one. */
    XaeroWaypoints.Spot sameMarker(ShareClient.Shared marker, BlockPos pos, List<XaeroWaypoints.Spot> spots) {
        if (AreaExplorer.SITE_GROUP.equals(marker.group())) {
            for (XaeroWaypoints.Spot spot : spots) {
                if (spot.name().equals(marker.name()) && spot.x() == pos.getX() && spot.z() == pos.getZ()) return spot;
            }
            return null;
        }
        if (AreaExplorer.BASES_GROUP.equals(marker.group()) || marker.name().startsWith(AreaExplorer.BASE_PREFIX)) {
            long spacing = Math.max(explorer.markerSpacing.get(), explorer.baseRadius.get());
            for (XaeroWaypoints.Spot spot : spots) {
                if (spot.name().startsWith(AreaExplorer.BASE_PREFIX) && ExplorerMarkers.near(spot, pos, spacing)) return spot;
            }
            return null;
        }
        return explorer.markerWork.markedAt(marker.name(), pos, spots);
    }

    /**
     * Every waypoint of the server here, by dimension - each dimension Xaero keeps waypoints for, empty
     * or not; null with no world. The favorites aren't: one at a marker's block mustn't keep it there.
     */
    Map<String, List<ShareClient.Local>> localWaypoints() {
        if (!XaeroWaypoints.isReady()) return null;
        Map<String, List<ShareClient.Local>> byDimension = new HashMap<>();
        for (String dimension : XaeroWaypoints.dimensions()) byDimension.put(dimension, new ArrayList<>());
        for (XaeroWaypoints.Saved w : XaeroWaypoints.allOnServer()) {
            if (ExplorerSite.isFavorite(w)) continue;
            byDimension.computeIfAbsent(w.dimension(), d -> new ArrayList<>()).add(new ShareClient.Local(w.name(), w.x(), w.y(), w.z()));
        }
        return byDimension;
    }

    /**
     * Takes out the waypoints here the other PC's markers went to, now taken out there: at their block,
     * with their name, or in one of Area Explorer's sets. False if there's no world to take them from.
     */
    boolean removeSharedMarkers(String dimension, List<ShareClient.Local> locals) {
        if (!XaeroWaypoints.isReady()) return false;
        Map<String, String> byBlock = new HashMap<>();
        for (ShareClient.Local local : locals) byBlock.put(local.x() + " " + local.z(), local.name());
        return XaeroWaypoints.remove(dimension, w -> {
            String name = byBlock.get(w.x() + " " + w.z());
            return name != null && (name.equals(w.name()) || managedSet(w.set()));
        }) >= 0;
    }

    /** One of the sets Area Explorer's markers go into: a group's, or marker-list. */
    boolean managedSet(String set) {
        String list = explorer.markerListName.get().trim().isEmpty() ? "Area Explorer" : explorer.markerListName.get().trim();
        return ExplorerMarkers.groupNames().contains(set) || list.equals(set);
    }

    // Markers taken out: one set for the three sharing them

    /** How long the site is left alone after it couldn't take the markers taken out. */
    static final long REMOVALS_RETRY_MS = 30_000;
    /** Taken out by the site's own say: it isn't told of them again. */
    final Set<MarkerDeletions.Spot> removedBySite = new HashSet<>();
    final AtomicBoolean removalsInFlight = new AtomicBoolean();
    volatile long removalsFailedAt;

    /** This PC's markers are the ones the other PC and the site have: it explores (share-mode Serve), or there's only the site. */
    boolean keepsMarkers() {
        AreaExplorer.ShareMode mode = explorer.shareMode.get();
        return mode == AreaExplorer.ShareMode.Serve || mode == AreaExplorer.ShareMode.Off && explorer.siteWork.siteTarget() != null;
    }

    static boolean minimapInstalled() {
        FabricLoader loader = FabricLoader.getInstance();
        return loader.isModLoaded("xaerominimap") || loader.isModLoaded("xaerobetterpvp");
    }

    /** Area Explorer's markers in Xaero, every dimension of this server, by block, with their names. */
    Map<MarkerDeletions.Spot, String> trackedMarkers() {
        Map<MarkerDeletions.Spot, String> tracked = new LinkedHashMap<>();
        for (XaeroWaypoints.Saved w : XaeroWaypoints.allOnServer()) {
            if (managedSet(w.set())) tracked.putIfAbsent(new MarkerDeletions.Spot(w.dimension(), w.x(), w.y(), w.z()), w.name());
        }
        return tracked;
    }

    /**
     * On the PC that keeps the markers: the ones the other PC took out go here too; then the ones gone
     * from Xaero since the last look are kept as taken out - the other PC takes them out as well, the
     * site is told (but of the ones it took out itself), and exploring doesn't put them back.
     */
    void tickMarkerDeletions() {
        if (!keepsMarkers() || mc.world == null || mc.player == null) return;
        var entry = mc.getCurrentServerEntry();
        if (entry == null || !minimapInstalled() || !XaeroWaypoints.isReady()) return;
        String server = entry.address.toLowerCase(Locale.ROOT);
        Set<MarkerDeletions.Spot> asked = AreaExplorer.DELETIONS.requests(server);
        Set<String> dimensions = XaeroWaypoints.dimensions();
        Map<String, Set<MarkerDeletions.Spot>> askedIn = new HashMap<>();
        for (MarkerDeletions.Spot spot : asked) askedIn.computeIfAbsent(spot.dimension(), d -> new HashSet<>()).add(spot);
        askedIn.forEach((dimension, spots) -> XaeroWaypoints.remove(dimension,
            w -> managedSet(w.set()) && spots.contains(new MarkerDeletions.Spot(dimension, w.x(), w.y(), w.z()))));
        Map<MarkerDeletions.Spot, String> now = trackedMarkers();
        List<MarkerDeletions.Removed> gone = AreaExplorer.DELETIONS.look(server, now, dimensions, removedBySite, System.currentTimeMillis());
        // Asked for and not here: gone already, or never was
        List<MarkerDeletions.Spot> nothing = new ArrayList<>();
        for (MarkerDeletions.Spot spot : asked) {
            if (dimensions.contains(spot.dimension()) && !now.containsKey(spot)) nothing.add(spot);
        }
        if (!nothing.isEmpty()) AreaExplorer.DELETIONS.dropRequests(server, nothing);
        int lost = AreaExplorer.DELETIONS.lost();
        if (lost > 0) {
            AreaExplorer.FILE_LOG.warn("Markers: %d gone from Xaero at once - taken as lost, not taken out".formatted(lost));
            explorer.warning("(highlight)%d(default) markers are gone from Xaero's waypoints at once - taken as Xaero losing them, not as taken out: they stay on the other PC and the site.", lost);
        }
        long told = gone.stream().filter(MarkerDeletions.Removed::toSite).count();
        if (!gone.isEmpty()) {
            AreaExplorer.FILE_LOG.info("Markers: %d taken out of Xaero's waypoints (%d by the other PC's say) - kept as taken out".formatted(gone.size(), asked.size() - nothing.size()));
        }
        if (told > 0) {
            String others = explorer.shareMode.get() == AreaExplorer.ShareMode.Serve ? explorer.siteWork.siteTarget() != null ? "the other PC and the site" : "the other PC" : "the site";
            explorer.info("(highlight)%d(default) markers taken out - %s take%s them out too.", told, others, others.equals("the site") ? "s" : "");
        }
        reportRemovedToSite(server);
    }

    /** The markers taken out the site hasn't heard of: sent on the files thread, a dimension at a time. */
    void reportRemovedToSite(String server) {
        String site = explorer.siteWork.siteTarget();
        if (site == null || System.currentTimeMillis() - removalsFailedAt < REMOVALS_RETRY_MS) return;
        List<MarkerDeletions.Removed> waiting = AreaExplorer.DELETIONS.unreported(server);
        if (waiting.isEmpty() || !removalsInFlight.compareAndSet(false, true)) return;
        String token = explorer.siteToken.get().trim();
        AreaExplorer.FILES.execute(() -> {
            try {
                Map<String, List<MarkerDeletions.Removed>> byDimension = new LinkedHashMap<>();
                for (MarkerDeletions.Removed removed : waiting) byDimension.computeIfAbsent(removed.spot().dimension(), d -> new ArrayList<>()).add(removed);
                for (var entry : byDimension.entrySet()) {
                    List<MarkerDeletions.Removed> all = entry.getValue();
                    for (int from = 0; from < all.size(); from += SiteSync.REMOVED_BATCH) {
                        List<MarkerDeletions.Removed> batch = all.subList(from, Math.min(all.size(), from + SiteSync.REMOVED_BATCH));
                        JsonArray list = new JsonArray();
                        for (MarkerDeletions.Removed removed : batch) {
                            JsonObject json = new JsonObject();
                            String name = removed.name();
                            json.addProperty("kind", name.startsWith(AreaExplorer.BASE_PREFIX) ? "BASE" : name.startsWith(ExplorerMarkers.LOOT_PREFIX) ? "ITEM" : "MARKER");
                            json.addProperty("name", name);
                            json.addProperty("x", removed.spot().x());
                            json.addProperty("y", removed.spot().y());
                            json.addProperty("z", removed.spot().z());
                            list.add(json);
                        }
                        boolean taken = AreaExplorer.SITE.sendRemovedMarkers(site, token, new SiteSync.Scope(server, AreaExplorer.fileSafe(entry.getKey())), list, problem -> {
                            AreaExplorer.FILE_LOG.warn("Site: " + problem);
                            mc.execute(() -> explorer.warning("Site: %s", problem));
                        });
                        if (!taken) {
                            removalsFailedAt = System.currentTimeMillis();
                            return;
                        }
                        AreaExplorer.DELETIONS.reported(server, batch);
                    }
                }
            } finally {
                removalsInFlight.set(false);
            }
        });
    }
}
