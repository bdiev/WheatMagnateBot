package dev.onfocus.addon.modules;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.onfocus.addon.hud.HudData;
import dev.onfocus.addon.explore.CoveragePlanner.Area;
import dev.onfocus.addon.explore.FindsArchive;
import dev.onfocus.addon.explore.MapSync;
import dev.onfocus.addon.explore.MarkerDeletions;
import dev.onfocus.addon.explore.NearestPoints;
import dev.onfocus.addon.explore.SiteCommands;
import dev.onfocus.addon.explore.SiteSync;
import dev.onfocus.addon.explore.VisitedFavorites;
import dev.onfocus.addon.xaero.XaeroMapFolders;
import dev.onfocus.addon.xaero.XaeroWaypoints;
import meteordevelopment.meteorclient.settings.*;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.screen.DisconnectedScreen;
import net.minecraft.client.gui.screen.DownloadingTerrainScreen;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.screen.TitleScreen;
import net.minecraft.client.gui.screen.multiplayer.ConnectScreen;
import net.minecraft.client.gui.screen.multiplayer.MultiplayerScreen;
import net.minecraft.client.network.ServerAddress;
import net.minecraft.client.network.ServerInfo;
import net.minecraft.client.option.ServerList;
import net.minecraft.item.Item;
import net.minecraft.world.World;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;

/** Area Explorer's link to the site: the archive of finds and what is sent of it, live status, favorites and commands given there. */
final class ExplorerSite {
    private final MinecraftClient mc = MinecraftClient.getInstance();
    private final AreaExplorer explorer;

    ExplorerSite(AreaExplorer explorer) {
        this.explorer = explorer;
    }

    /**
     * Finds an administrator starred on the site: a Xaero set kept the same as the site's favorites, on
     * every PC with site-favorites. Apart from Area Explorer's markers: one taken out of it takes nothing
     * off the site. Only its "★ " waypoints are its own - one put in it by hand stays.
     */
    static final String FAVORITES_GROUP = "Favorites", FAVORITE_PREFIX = "★ ";
    static final int FAVORITE_COLOR = 0xFFAA00;

    /**
     * The all-finds archives, by table file: only ever touched on {@link #FILES}, so reading and
     * writing them never holds the game up.
     */
    static final Map<Path, FindsArchive> ARCHIVES = new HashMap<>();
    /**
     * With the module off or the server left, what the site didn't take yet (finds, run log lines)
     * is tried again this often, on {@link #FILES}, until it has it all.
     */
    static final long SITE_RETRY_SECONDS = 30;
    static ScheduledFuture<?> siteRetry;
    /** A retry waits on {@link #FILES}: no second one goes behind it. */
    static final AtomicBoolean SITE_RETRY_QUEUED = new AtomicBoolean();
    /** The site and token last sent to: the retries and the last try on closing the game use them. */
    static volatile String lastSite, lastSiteToken;
    /** Servers (folder and site) whose leftovers were picked up this session with the module off. */
    static final Set<String> SITE_CAUGHT_UP = new HashSet<>();
    /** Favorites the player has been at, till the site has taken their stars off. */
    static final VisitedFavorites VISITED = new VisitedFavorites(FabricLoader.getInstance().getGameDir().resolve("onfocus").resolve("visited-favorites.tsv"));
    /** Archives whose earlier finds were tracked for the site this session, by archive and site. */
    static final Set<String> SITE_BACKFILLED = new HashSet<>();
    /** A find for the site is waiting: it goes this many ticks on, not with the half-minute sync - the page shows it in seconds. */
    static final int SITE_FIND_DELAY_TICKS = 3 * 20;
    /** Where the site's run log goes while off the server: the scope last seen in a world. */
    SiteSync.Scope lastSiteScope;
    long coverageSentNanos;
    static final long COVERAGE_SITE_MIN_NANOS = 5_000_000_000L, COVERAGE_SITE_RESEND_NANOS = 30_000_000_000L;

    /** The all-finds files of the server and dimension we're in: their folder, the server and the dimension. */
    /** {@code site}: the site to send finds to, or null with site-sync off. */
    record ArchiveSpot(Path dir, String server, String dimension, String site) {
        Path key() {
            return dir.resolve(dimension);
        }

        SiteSync.Scope scope() {
            return new SiteSync.Scope(server.toLowerCase(Locale.ROOT), dimension);
        }
    }

    ArchiveSpot archiveSpot() {
        return archiveSpot(mc.world.getRegistryKey().getValue().getPath());
    }

    /** The all-finds files of the server we're on, for a dimension by its name ("the_nether"). */
    ArchiveSpot archiveSpot(String dimension) {
        var server = mc.getCurrentServerEntry();
        String where = server != null ? server.address : "singleplayer";
        Path dir = FabricLoader.getInstance().getGameDir().resolve("onfocus").resolve("signs").resolve(AreaExplorer.fileSafe(where));
        return new ArchiveSpot(dir, server != null ? server.address : "Singleplayer", AreaExplorer.fileSafe(dimension), siteTarget());
    }

    /** Runs the action on the files thread with the archive, loaded first - with the earlier runs' files taken in - if it isn't yet. */
    boolean withArchive(java.util.function.Consumer<FindsArchive> action) {
        if (!explorer.allFinds.get() || mc.world == null) return false;
        return withArchive(archiveSpot(), action);
    }

    /** {@link #withArchive(java.util.function.Consumer)} for the archive of any dimension of this server. */
    boolean withArchive(ArchiveSpot spot, java.util.function.Consumer<FindsArchive> action) {
        if (!explorer.allFinds.get()) return false;
        AreaExplorer.FILES.execute(() -> {
            try {
                FindsArchive archive = ARCHIVES.get(spot.key());
                if (archive == null) {
                    Files.createDirectories(spot.dir());
                    archive = FindsArchive.load(spot.dir(), spot.server(), spot.dimension());
                    int before = archive.size();
                    int imported = archive.importRunFiles(spot.dir(), spot.dimension());
                    ARCHIVES.put(spot.key(), archive);
                    AreaExplorer.FILE_LOG.info("All finds: %d in %s, %d new from the runs' files".formatted(before, archive.textFile(), imported));
                    if (imported > 0) {
                        Path file = archive.textFile();
                        mc.execute(() -> explorer.report("Took (highlight)%d(default) finds of earlier runs into (highlight)%s(default), no repeats.", imported, file));
                    }
                }
                // The site gets the finds from before it was set up too, once
                if (spot.site() != null && SITE_BACKFILLED.add(spot.key() + " " + spot.site())) {
                    int queued = AreaExplorer.SITE.track(spot.scope(), archive, spot.site());
                    if (queued > 0) AreaExplorer.FILE_LOG.info("Site: %d earlier finds of %s queued for %s".formatted(queued, spot.key(), spot.site()));
                }
                action.accept(archive);
            } catch (IOException | RuntimeException e) {
                AreaExplorer.FILE_LOG.error("All finds file failed", e);
            }
        });
        return true;
    }

    void archiveFind(FindsArchive.Find find) {
        HudData.found(find.name(), find.x(), find.y(), find.z());
        boolean toSite = siteTarget() != null;
        // What's new goes to the site from the file, with the next flush
        withArchive(archive -> archive.add(find));
        // A few seconds' wait gathers the finds of the same chunks into one request
        if (toSite && explorer.siteFindTicks == 0) explorer.siteFindTicks = SITE_FIND_DELAY_TICKS;
    }

    /** Sends the finds waiting for the site (on the files thread, after the ones just archived). */
    void flushSiteFinds() {
        String site = siteTarget();
        if (site == null) return;
        String token = explorer.siteToken.get().trim();
        AreaExplorer.FILES.execute(() -> AreaExplorer.SITE.flush(site, token, problem -> {
            AreaExplorer.FILE_LOG.warn("Site: " + problem);
            mc.execute(() -> explorer.warning("Site: %s", problem));
        }));
    }

    /** Xaero's map drawn so far still goes to the site (with map-sync on), then the upload stops. */
    void finishMap() {
        if (siteTarget() == null || !explorer.mapSync.get() || !explorer.xaero) AreaExplorer.MAP.stop();
        else AreaExplorer.MAP.finish();
    }

    /**
     * Keeps trying what the site didn't take - finds, run log lines - every half minute after the
     * module is off or the server is left, until it has it all. Off with site-sync off.
     */
    void retrySite() {
        String site = siteTarget();
        if (site == null) {
            lastSite = null;
            stopSiteRetry();
            return;
        }
        lastSite = site;
        lastSiteToken = explorer.siteToken.get().trim();
        Consumer<String> problem = message -> {
            AreaExplorer.FILE_LOG.warn("Site: " + message);
            mc.execute(() -> explorer.warning("Site: %s", message));
        };
        synchronized (ExplorerSite.class) {
            if (siteRetry != null && !siteRetry.isDone()) return;
            siteRetry = AreaExplorer.SITE_RETRY.scheduleWithFixedDelay(() -> {
                if (!SITE_RETRY_QUEUED.compareAndSet(false, true)) return;
                AreaExplorer.FILES.execute(() -> {
                    SITE_RETRY_QUEUED.set(false);
                    String to = lastSite, token = lastSiteToken;
                    if (to == null) return;
                    writeArchives();
                    AreaExplorer.SITE.flush(to, token, problem);
                    if (!AreaExplorer.SITE.pending(to)) {
                        AreaExplorer.FILE_LOG.info("Site: everything waiting was sent to " + to);
                        stopSiteRetry();
                    }
                });
            }, SITE_RETRY_SECONDS, SITE_RETRY_SECONDS, TimeUnit.SECONDS);
        }
    }

    static synchronized void stopSiteRetry() {
        if (siteRetry != null) siteRetry.cancel(false);
        siteRetry = null;
    }

    /** Writes the all-finds files with finds not on disk yet (on the files thread): the site's mark only goes as far as the file. */
    static void writeArchives() {
        for (FindsArchive archive : ARCHIVES.values()) {
            if (!archive.isDirty()) continue;
            try {
                archive.write();
            } catch (IOException e) {
                AreaExplorer.FILE_LOG.error("Writing the all finds file failed", e);
            }
        }
    }

    /** Closing the game: one last go at what the site didn't take, for a few seconds at most. Finds not sent go next time. */
    static void sendSiteOnExit() {
        String site = lastSite, token = lastSiteToken;
        if (site == null) return;
        Future<?> last = AreaExplorer.FILES.submit(() -> {
            writeArchives();
            if (AreaExplorer.SITE.pending(site)) AreaExplorer.SITE.flush(site, token, problem -> AreaExplorer.FILE_LOG.warn("Site on exit: " + problem));
        });
        try {
            last.get(10, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (ExecutionException | TimeoutException | CancellationException e) {
            AreaExplorer.FILE_LOG.warn("Gave up sending the rest to the site on exit");
        }
    }

    /**
     * Off, on a server: the finds of its all-finds files the site didn't get (an earlier game, a run
     * stopped with the site out of reach) and Xaero's map drawn so far go to it, once a session.
     */
    void catchUpSite(String site) {
        if (!explorer.allFinds.get() && !explorer.mapSync.get()) return;
        ArchiveSpot here = archiveSpot();
        if (!SITE_CAUGHT_UP.add(here.dir() + " " + site)) return;
        if (explorer.allFinds.get() && Files.isDirectory(here.dir())) {
            try (var files = Files.list(here.dir())) {
                files.map(file -> file.getFileName().toString())
                    .filter(name -> name.startsWith("all-finds_") && name.endsWith(".csv"))
                    .map(name -> name.substring("all-finds_".length(), name.length() - ".csv".length()))
                    .forEach(dimension -> withArchive(archiveSpot(dimension), archive -> {}));
            } catch (IOException e) {
                AreaExplorer.FILE_LOG.warn("Site: couldn't list the all-finds files of " + here.dir() + ": " + e);
            }
        }
        String token = explorer.siteToken.get().trim();
        syncMap(site, token, here.scope());
        finishMap();
        retrySite();
    }

    /** The site's address with site-sync on and set up, else null. */
    String siteTarget() {
        if (!explorer.siteSync.get()) return null;
        String url = explorer.siteUrl.get().trim();
        return url.isEmpty() || explorer.siteToken.get().isBlank() ? null : url;
    }

    /**
     * Sends the run's status, and the finds waiting, to the site (on the files thread). Problems
     * reaching it are said in chat once each, not every time.
     */
    void syncSite() {
        String site = siteTarget();
        if (site == null) return;
        String token = explorer.siteToken.get().trim();
        lastSite = site;
        lastSiteToken = token;
        syncLiveSite();
        SiteSync.Scope scope = mc.world != null ? archiveSpot().scope() : null;
        AreaExplorer.FILES.execute(() -> {
            AreaExplorer.SITE.flush(site, token, problem -> {
                AreaExplorer.FILE_LOG.warn("Site: " + problem);
                mc.execute(() -> explorer.warning("Site: %s", problem));
            });
        });
        syncMap(site, token, scope);
    }

    void syncLiveSite() {
        String site = siteTarget();
        if (site == null || mc.world == null || mc.player == null) return;
        SiteSync.Scope scope = archiveSpot().scope();
        if (mc.getCurrentServerEntry() != null) rememberSiteScope(scope);
        sendLiveStatus(site, scope, siteStatus());
    }

    /** The status, with what became of the site's commands; the commands in the answer are handled on the game thread. */
    void sendLiveStatus(String site, SiteSync.Scope scope, JsonObject status) {
        JsonArray updates = AreaExplorer.COMMANDS.pending(site);
        AreaExplorer.SITE.sendLiveStatus(site, explorer.siteToken.get().trim(), scope, status, updates, problem -> {
            AreaExplorer.FILE_LOG.warn("Site: " + problem);
            mc.execute(() -> explorer.warning("Site: %s", problem));
        }, commands -> mc.execute(() -> {
            for (JsonElement command : commands) {
                if (command.isJsonObject()) siteCommand(site, command.getAsJsonObject());
            }
        }), acks -> AreaExplorer.COMMANDS.acknowledged(site, updates, acks));
    }

    /** "site server version" of the site's favorites last made Xaero's Favorites set here: the site sends them again only when they change. */
    volatile String favoritesHad = "";

    /**
     * With site-favorites, on a server, Xaero's Minimap in: asks the site whether its favorites for the
     * server changed (every few seconds, with the share checks) - straight from the site, whatever the
     * PC does otherwise.
     */
    void tickFavorites() {
        tellVisited();
        if (!explorer.siteFavorites.get() || mc.world == null || mc.player == null || mc.getCurrentServerEntry() == null || !ExplorerShare.minimapInstalled()) return;
        String site = explorer.siteUrl.get().trim(), token = explorer.siteToken.get().trim();
        if (site.isEmpty() || token.isEmpty() || !XaeroWaypoints.isReady()) return;
        String server = archiveSpot().scope().server();
        String had = site + " " + server + " ";
        String version = favoritesHad.startsWith(had) ? favoritesHad.substring(had.length()) : "";
        AreaExplorer.SITE.fetchFavorites(site, token, server, version, problem -> {
            AreaExplorer.FILE_LOG.warn("Site favorites: " + problem);
            mc.execute(() -> explorer.warning("Site favorites: %s", problem));
        }, answer -> mc.execute(() -> takeSiteFavorites(site, server, answer)));
    }

    /**
     * The site's favorites for this server: Xaero's Favorites set here made the same. Kept as had once
     * every dimension of them has its waypoints; till then the site sends them again, and the ones of a
     * dimension never been in go in once it is.
     */
    void takeSiteFavorites(String site, String server, JsonObject answer) {
        if (mc.world == null || mc.getCurrentServerEntry() == null || !archiveSpot().scope().server().equalsIgnoreCase(server)) return;
        String version;
        List<Favorite> favorites = new ArrayList<>();
        try {
            version = answer.get("version").getAsString();
            for (JsonElement element : answer.getAsJsonArray("markers")) {
                JsonObject m = element.getAsJsonObject();
                String id = m.has("id") ? m.get("id").getAsString() : "";
                if (VISITED.contains(site, id)) continue; // been at already, the site only hasn't heard yet
                favorites.add(new Favorite(id, m.get("dimension").getAsString(), m.get("name").getAsString(),
                    m.get("x").getAsInt(), m.get("y").getAsInt(), m.get("z").getAsInt()));
            }
        } catch (RuntimeException e) {
            return; // not a list to read: the site sends it again
        }
        starred = favorites;
        starredOn = site + " " + server;
        Set<String> ids = new HashSet<>();
        for (Favorite favorite : favorites) ids.add(favorite.id());
        awayFrom.retainAll(ids);
        if (Boolean.TRUE.equals(mirrorFavorites(favorites, true))) favoritesHad = site + " " + server + " " + version;
    }

    /** A find starred on the site: its id there (empty from an older site), its dimension, its name there and its block. */
    record Favorite(String id, String dimension, String name, int x, int y, int z) {}

    /** The site's favorites on the server last asked about, every dimension, and which site and server that is. */
    List<Favorite> starred = List.of();
    String starredOn = "";
    /** Ids of favorites the player has been away from since they were starred: coming near one of these is a visit. */
    final Set<String> awayFrom = new HashSet<>();
    /** Coming this near a favorite, in blocks at any height, is having been at it. */
    static final int VISIT_RADIUS = 48;
    static final int NEAR_CHECK_TICKS = 5;
    int nearTicks;

    /** The player flying about, a few times a second: favorites come near lose their stars, and the nearest left are the ones shown. */
    void tickNearFavorites() {
        if (++nearTicks < NEAR_CHECK_TICKS) return;
        nearTicks = 0;
        if (!explorer.siteFavorites.get() || mc.world == null || mc.player == null || mc.getCurrentServerEntry() == null || explorer.reconnecting) return;
        double x = mc.player.getX(), z = mc.player.getZ();
        // A run over an area passes over everything in it: no visit
        if (explorer.unstarVisited.get() && !starred.isEmpty() && (explorer.phase == AreaExplorer.Phase.IDLE || explorer.paused)) {
            SiteSync.Scope here = archiveSpot().scope();
            if (starredOn.equals(explorer.siteUrl.get().trim() + " " + here.server())) {
                for (Favorite favorite : List.copyOf(starred)) {
                    if (favorite.id().isEmpty() || !favorite.dimension().equals(here.dimension())) continue;
                    // One starred while standing at it isn't visited till the player has been away
                    if (Math.hypot(favorite.x() + 0.5 - x, favorite.z() + 0.5 - z) > VISIT_RADIUS) awayFrom.add(favorite.id());
                    else if (awayFrom.remove(favorite.id())) visited(favorite);
                }
            }
        }
        if (ExplorerShare.minimapInstalled() && XaeroWaypoints.isReady()) {
            XaeroWaypoints.show(FAVORITES_GROUP, ExplorerSite::isFavorite,
                (xs, zs, shown) -> NearestPoints.pick(xs, zs, shown, explorer.nearestFavorites.get(), x, z));
        }
    }

    /** The player has been at a favorite: its waypoint goes here at once, its star on the site as soon as that hears. */
    void visited(Favorite favorite) {
        if (!VISITED.add(explorer.siteUrl.get().trim(), favorite.id())) return;
        starred = starred.stream().filter(other -> !other.id().equals(favorite.id())).toList();
        if (ExplorerShare.minimapInstalled()) mirrorFavorites(starred, false);
        long left = starred.stream().filter(other -> other.dimension().equals(favorite.dimension())).count();
        explorer.info("Visited (highlight)%s(default): out of the favorites, (highlight)%d(default) left here.", favorite.name(), left);
        tellVisited();
    }

    /** Tells the site which favorites were visited, till it has taken it: in the main menu too. */
    void tellVisited() {
        String site = explorer.siteUrl.get().trim(), token = explorer.siteToken.get().trim();
        if (site.isEmpty() || token.isEmpty()) return;
        AreaExplorer.SITE.sendVisitedFavorites(site, token, VISITED, problem -> {
            AreaExplorer.FILE_LOG.warn("Site favorites: " + problem);
            mc.execute(() -> explorer.warning("Site favorites: %s", problem));
        });
    }

    /** One of the Favorites set's own waypoints. */
    static boolean isFavorite(XaeroWaypoints.Saved w) {
        return FAVORITES_GROUP.equals(w.set()) && w.name().startsWith(FAVORITE_PREFIX);
    }

    static String favoriteKey(String dimension, String name, int x, int y, int z) {
        return dimension + " " + x + " " + y + " " + z + " " + name;
    }

    /**
     * Makes Xaero's Favorites set, every dimension of this server, the favorites: the ones not there
     * put in, shown; its own waypoints not among them (unstarred, taken off the site) taken out. Whether
     * every one is in - false if a dimension of them has no waypoints here yet; null with no world.
     */
    Boolean mirrorFavorites(List<Favorite> favorites, boolean tell) {
        if (!XaeroWaypoints.isReady()) return null;
        Set<String> dimensions = XaeroWaypoints.dimensions();
        if (dimensions.isEmpty()) return null;
        Set<String> wanted = new HashSet<>();
        for (Favorite f : favorites) wanted.add(favoriteKey(f.dimension(), FAVORITE_PREFIX + f.name(), f.x(), f.y(), f.z()));
        Set<String> there = new HashSet<>();
        Set<String> stale = new HashSet<>();
        for (XaeroWaypoints.Saved w : XaeroWaypoints.allOnServer()) {
            if (!isFavorite(w)) continue;
            String key = favoriteKey(w.dimension(), w.name(), w.x(), w.y(), w.z());
            if (wanted.contains(key)) there.add(key);
            else stale.add(w.dimension());
        }
        int removed = 0;
        for (String dimension : stale) {
            removed += Math.max(0, XaeroWaypoints.remove(dimension,
                w -> isFavorite(w) && !wanted.contains(favoriteKey(dimension, w.name(), w.x(), w.y(), w.z()))));
        }
        boolean complete = true;
        Map<String, List<XaeroWaypoints.NewWaypoint>> missing = new LinkedHashMap<>();
        for (Favorite f : favorites) {
            String name = FAVORITE_PREFIX + f.name();
            String key = favoriteKey(f.dimension(), name, f.x(), f.y(), f.z());
            if (there.contains(key)) continue;
            if (!dimensions.contains(f.dimension())) {
                complete = false; // never in that dimension here: Xaero has nowhere to put it yet
                continue;
            }
            there.add(key);
            missing.computeIfAbsent(f.dimension(), d -> new ArrayList<>())
                .add(new XaeroWaypoints.NewWaypoint(name, ExplorerMarkers.initials(f.name()), f.x(), f.y(), f.z(), FAVORITE_COLOR));
        }
        int added = 0;
        for (var entry : missing.entrySet()) {
            if (XaeroWaypoints.addAllIn(entry.getKey(), Map.of(FAVORITES_GROUP, entry.getValue()), false)) added += entry.getValue().size();
            else complete = false;
        }
        if (tell && (added > 0 || removed > 0)) {
            explorer.info("Favorites from the site: (highlight)%d(default) put in Xaero's set %s, (highlight)%d(default) taken out.", added, FAVORITES_GROUP, removed);
        }
        return complete;
    }

    /**
     * An area sent from the site's map: explored or rescanned as if picked on Xaero's World Map -
     * if it's this server and the dimension the player is in. Each command runs once: one sent again
     * (the site didn't hear back) only has the site told again how it went. Taken or turned down, and
     * why, goes back to the site with the next status upload.
     */
    void siteCommand(String site, JsonObject command) {
        if (command.has("kind") && "WAYPOINT".equals(command.get("kind").getAsString())) {
            siteWaypoint(site, command);
            return;
        }
        if (command.has("kind") && "UNMARK".equals(command.get("kind").getAsString())) {
            siteUnmark(site, command);
            return;
        }
        if (mc.world == null || mc.player == null) {
            // In the main menu: joins the command's server first; anywhere else (connecting) the site sends it again
            if (!explorer.isActive() && joinCommand == null && inMainMenu()) joinFromMenu(site, command);
            return;
        }
        String id = command.has("id") ? command.get("id").getAsString() : "";
        if (!id.isEmpty() && AreaExplorer.COMMANDS.known(site, id)) {
            AreaExplorer.COMMANDS.resend(site, id);
            syncLiveSite();
            return;
        }
        if (!explorer.siteCommands.get()) {
            explorer.warning("%s asked from the site to %s an area, but site-commands is off.", commandBy(command), commandWhat(command));
            rejectSiteCommand(site, id, "site-commands is off in the mod");
            return;
        }
        runSiteCommand(site, id, command);
    }

    /**
     * A marker an administrator put on the site's map: into Xaero's waypoints of its dimension, in a set
     * of its own ("Site Markers"), shown - and so, with share-mode Serve, to the PC that takes them. Only
     * on the marker's server: until the game is there (in the main menu, on another server, never in
     * that dimension yet) it isn't confirmed, so the site sends it again and it goes in then. One that's
     * there already counts as put in.
     */
    void siteWaypoint(String site, JsonObject command) {
        String id = command.has("id") ? command.get("id").getAsString() : "";
        if (!id.isEmpty() && AreaExplorer.COMMANDS.known(site, id)) {
            AreaExplorer.COMMANDS.resend(site, id);
            return;
        }
        if (mc.world == null || mc.player == null || mc.getCurrentServerEntry() == null) return;
        String server = command.get("server").getAsString(), dimension = command.get("dimension").getAsString();
        if (!archiveSpot().scope().server().equalsIgnoreCase(server)) return;
        String name = command.get("name").getAsString();
        int x = command.get("x").getAsInt(), y = command.get("y").getAsInt(), z = command.get("z").getAsInt();
        int rgb = command.has("color") && !command.get("color").isJsonNull() ? command.get("color").getAsInt() : 0xFFFFFF;
        FabricLoader loader = FabricLoader.getInstance();
        if (!loader.isModLoaded("xaerominimap") && !loader.isModLoaded("xaerobetterpvp")) {
            explorer.warning("%s put the marker %s on the site's map, but Xaero's Minimap isn't installed to put it in.", commandBy(command), name);
            rejectSiteCommand(site, id, "Xaero's Minimap isn't installed");
            return;
        }
        if (!XaeroWaypoints.isReady()) return;
        boolean there = XaeroWaypoints.in(dimension).stream().anyMatch(spot -> spot.name().equals(name) && spot.x() == x && spot.z() == z);
        if (!there && !XaeroWaypoints.addAllIn(dimension,
            Map.of(AreaExplorer.SITE_GROUP, List.of(new XaeroWaypoints.NewWaypoint(name, ExplorerMarkers.initials(name), x, y, z, rgb))), false)) {
            return; // never in that dimension here: Xaero has nowhere to put it yet
        }
        AreaExplorer.SITE_COLORS.put(mc.getCurrentServerEntry().address.toLowerCase(Locale.ROOT), dimension, x, y, z, rgb);
        if (!there) {
            explorer.info("(highlight)%s(default) put a marker on the site's map: (highlight)%s(default) at %d %d %d in %s.", commandBy(command), name, x, y, z,
                FindsArchive.prettyName(dimension));
        }
        if (!id.isEmpty()) AreaExplorer.COMMANDS.set(site, id, SiteCommands.State.COMPLETED,
            there ? "Already in Xaero's waypoints" : "Put in Xaero's waypoints (set " + AreaExplorer.SITE_GROUP + ")");
        syncLiveSite();
    }

    /**
     * A find an administrator took off the site: its waypoint goes from Xaero here - and so from the
     * other PC. A base's at its block, a marker's at its block, loot's near enough to be its pile's.
     * As a marker from the site, only once the game is on the find's server.
     */
    void siteUnmark(String site, JsonObject command) {
        String id = command.has("id") ? command.get("id").getAsString() : "";
        if (!id.isEmpty() && AreaExplorer.COMMANDS.known(site, id)) {
            AreaExplorer.COMMANDS.resend(site, id);
            return;
        }
        if (mc.world == null || mc.player == null || mc.getCurrentServerEntry() == null) return;
        String server = command.get("server").getAsString(), dimension = command.get("dimension").getAsString();
        if (!archiveSpot().scope().server().equalsIgnoreCase(server)) return;
        if (!ExplorerShare.minimapInstalled()) {
            if (!id.isEmpty()) AreaExplorer.COMMANDS.set(site, id, SiteCommands.State.COMPLETED, "Xaero's Minimap isn't installed: no waypoint to take out");
            syncLiveSite();
            return;
        }
        if (!XaeroWaypoints.isReady()) return;
        String kind = command.has("findKind") ? command.get("findKind").getAsString() : "MARKER";
        String name = command.get("name").getAsString();
        int x = command.get("x").getAsInt(), y = command.get("y").getAsInt(), z = command.get("z").getAsInt();
        long reach = 2L * ExplorerMarkers.LOOT_RADIUS;
        List<MarkerDeletions.Spot> taken = new ArrayList<>();
        int removed = XaeroWaypoints.remove(dimension, w -> {
            if (!explorer.shareWork.managedSet(w.set())) return false;
            long dx = w.x() - x, dz = w.z() - z;
            boolean same = switch (kind) {
                case "BASE" -> w.name().startsWith(AreaExplorer.BASE_PREFIX) && w.x() == x && w.z() == z;
                case "ITEM" -> w.name().startsWith(ExplorerMarkers.LOOT_PREFIX) && dx * dx + dz * dz <= reach * reach;
                default -> w.x() == x && w.y() == y && w.z() == z;
            };
            if (same) taken.add(new MarkerDeletions.Spot(dimension, w.x(), w.y(), w.z()));
            return same;
        });
        if (removed < 0) return;
        explorer.shareWork.removedBySite.addAll(taken);
        if (removed > 0) {
            explorer.info("(highlight)%s(default) took (highlight)%s(default) off the site: its marker is taken out here%s.", commandBy(command), name,
                explorer.shareMode.get() == AreaExplorer.ShareMode.Serve ? " and on the other PC" : "");
        }
        if (!id.isEmpty()) AreaExplorer.COMMANDS.set(site, id, SiteCommands.State.COMPLETED,
            removed > 0 ? "Took out " + removed + (removed == 1 ? " waypoint" : " waypoints") : "No waypoint of it here");
        syncLiveSite();
    }

    static String commandBy(JsonObject command) {
        return command.has("by") ? command.get("by").getAsString() : "the site";
    }

    static String commandWhat(JsonObject command) {
        return command.has("kind") && "RESCAN".equals(command.get("kind").getAsString()) ? "rescan" : "explore";
    }

    /** Explores or rescans the command's area, if this is its server and dimension; turned down and why if not. */
    void runSiteCommand(String site, String id, JsonObject command) {
        String kind = command.has("kind") ? command.get("kind").getAsString() : "";
        String by = commandBy(command);
        String what = commandWhat(command);
        SiteSync.Scope here = archiveSpot().scope();
        String server = command.get("server").getAsString(), dimension = command.get("dimension").getAsString();
        if (!here.server().equalsIgnoreCase(server) || !here.dimension().equals(dimension)) {
            explorer.warning("%s asked from the site to %s an area in %s on %s - you're in %s on %s.", by, what,
                FindsArchive.prettyName(dimension), server, FindsArchive.prettyName(here.dimension()), here.server());
            rejectSiteCommand(site, id, "The player is in %s on %s, not in %s on %s".formatted(
                FindsArchive.prettyName(here.dimension()), here.server(), FindsArchive.prettyName(dimension), server));
            return;
        }
        int x1 = command.get("minCX").getAsInt(), z1 = command.get("minCZ").getAsInt(), x2 = command.get("maxCX").getAsInt(), z2 = command.get("maxCZ").getAsInt();
        explorer.info("(highlight)%s(default) sent you from the site to %s (highlight)%dx%d(default) chunks at X %d..%d, Z %d..%d.", by, what,
            x2 - x1 + 1, z2 - z1 + 1, x1 * 16, x2 * 16 + 15, z1 * 16, z2 * 16 + 15);
        if (!id.isEmpty()) {
            AreaExplorer.COMMANDS.set(site, id, SiteCommands.State.ACCEPTED, "");
            explorer.startingSiteCommand = id;
        }
        try {
            if ("RESCAN".equals(kind)) explorer.rescan(x1, z1, x2, z2, mc.world.getRegistryKey());
            else explorer.explore(x1, z1, x2, z2, mc.world.getRegistryKey());
        } finally {
            explorer.startingSiteCommand = null;
        }
        // start() marks it running; still only taken, the run didn't start (the game chat says why)
        if (!id.isEmpty() && AreaExplorer.COMMANDS.state(site, id) == SiteCommands.State.ACCEPTED) {
            AreaExplorer.COMMANDS.set(site, id, SiteCommands.State.REJECTED, "The run could not start - see the game chat");
            AreaExplorer.COMMANDS.setCurrent(null, null);
        }
        syncLiveSite();
    }

    /** A site command taken in the main menu: its server being joined, and the command run once there. */
    static final class JoinCommand {
        final String site, id, server, dimension;
        final JsonObject command;
        final long since = System.currentTimeMillis();
        /** The connection got under way: back on a menu screen now means it failed or was cancelled. */
        boolean connecting;
        boolean waitReported;
        int readyTicks;

        JoinCommand(String site, String id, JsonObject command, String server, String dimension) {
            this.site = site;
            this.id = id;
            this.command = command;
            this.server = server;
            this.dimension = dimension;
        }
    }

    JoinCommand joinCommand;
    /** In the right place after joining: this long for the world (and Xaero's map) to load before the run starts. */
    static final int JOIN_SETTLE_TICKS = 3 * 20;
    /** Sent to join and still on a menu screen this long: the connection never started. */
    static final long JOIN_START_MS = 15_000;
    /** The server and dimension last played in, for the site's card while in the main menu, after a restart too. */
    static final Path SITE_SCOPE_FILE = FabricLoader.getInstance().getGameDir().resolve("onfocus").resolve("site-scope.txt");

    /** No world and no connection going: the title screen, the server list, a disconnect screen, options... */
    boolean inMainMenu() {
        Screen screen = mc.currentScreen;
        return mc.world == null && !(screen instanceof ConnectScreen) && !(screen instanceof DownloadingTerrainScreen) && !(screen instanceof ReconnectScreen);
    }

    /**
     * In the main menu, with site-commands on: a status every few seconds, so the site can send this
     * game to any server - it joins, then explores or rescans there.
     */
    void checkInFromMenu() {
        explorer.offCheckInTicks = 0;
        String site = siteTarget();
        if (site == null || (!explorer.siteCommands.get() && !AreaExplorer.COMMANDS.hasPending(site)) || !inMainMenu()) return;
        SiteSync.Scope scope = menuScope();
        if (scope == null) return; // never on a server, none saved: nothing to show the card under
        JsonObject status = new JsonObject();
        status.addProperty("player", mc.getSession().getUsername());
        status.addProperty("phase", explorer.siteCommands.get() ? "MENU" : "IDLE");
        status.addProperty("mode", explorer.mode.get().name());
        status.addProperty("paused", false);
        sendLiveStatus(site, scope, status);
    }

    /** The server and dimension the site's card shows while in the menu: the last played in, else the first saved server. */
    SiteSync.Scope menuScope() {
        if (lastSiteScope != null) return lastSiteScope;
        try {
            List<String> lines = Files.exists(SITE_SCOPE_FILE) ? Files.readAllLines(SITE_SCOPE_FILE, StandardCharsets.UTF_8) : List.of();
            if (lines.size() >= 2 && !lines.get(0).isBlank() && !lines.get(1).isBlank()) {
                return lastSiteScope = new SiteSync.Scope(lines.get(0).trim(), lines.get(1).trim());
            }
        } catch (IOException e) {
            AreaExplorer.FILE_LOG.warn("Site: couldn't read " + SITE_SCOPE_FILE + ": " + e);
        }
        ServerList servers = new ServerList(mc);
        servers.loadFile();
        return servers.size() == 0 ? null : (lastSiteScope = new SiteSync.Scope(servers.get(0).address.toLowerCase(Locale.ROOT), "overworld"));
    }

    void rememberSiteScope(SiteSync.Scope scope) {
        if (scope.equals(lastSiteScope)) return;
        lastSiteScope = scope;
        try {
            Files.createDirectories(SITE_SCOPE_FILE.getParent());
            Files.writeString(SITE_SCOPE_FILE, scope.server() + "\n" + scope.dimension() + "\n", StandardCharsets.UTF_8);
        } catch (IOException e) {
            AreaExplorer.FILE_LOG.warn("Site: couldn't write " + SITE_SCOPE_FILE + ": " + e);
        }
    }

    /** A command that came to the main menu: taken (the site hears so), and its server joined. */
    void joinFromMenu(String site, JsonObject command) {
        String id = command.has("id") ? command.get("id").getAsString() : "";
        if (!id.isEmpty() && AreaExplorer.COMMANDS.known(site, id)) {
            AreaExplorer.COMMANDS.resend(site, id);
            checkInFromMenu();
            return;
        }
        String by = commandBy(command), what = commandWhat(command);
        if (!explorer.siteCommands.get()) {
            explorer.warning("%s asked from the site to %s an area, but site-commands is off.", by, what);
            if (!id.isEmpty()) AreaExplorer.COMMANDS.set(site, id, SiteCommands.State.REJECTED, "site-commands is off in the mod");
            checkInFromMenu();
            return;
        }
        String server = command.get("server").getAsString(), dimension = command.get("dimension").getAsString();
        if (server.equalsIgnoreCase("singleplayer")) {
            explorer.warning("%s asked from the site to %s an area in singleplayer - open the world first.", by, what);
            if (!id.isEmpty()) AreaExplorer.COMMANDS.set(site, id, SiteCommands.State.REJECTED, "The game is in the main menu and can't open a singleplayer world");
            checkInFromMenu();
            return;
        }
        ServerInfo info = savedServer(server);
        explorer.info("(highlight)%s(default) sent you from the site to %s an area in %s on (highlight)%s(default) - joining.", by, what,
            FindsArchive.prettyName(dimension), info.address);
        if (!id.isEmpty()) AreaExplorer.COMMANDS.set(site, id, SiteCommands.State.ACCEPTED, "Joining %s from the main menu".formatted(info.address));
        // The site hears it's taken before the connection takes the menu away
        checkInFromMenu();
        joinCommand = new JoinCommand(site, id, command, info.address, dimension);
        AreaExplorer.log("Site command %s: joining %s to %s in %s", id, info.address, what, dimension);
        mc.send(() -> ConnectScreen.connect(new MultiplayerScreen(new TitleScreen()), mc, ServerAddress.parse(info.address), info, false, null));
    }

    /** The server by address from the server list (its resource pack choice and all), else a new entry for it. */
    ServerInfo savedServer(String address) {
        ServerList servers = new ServerList(mc);
        servers.loadFile();
        for (int i = 0; i < servers.size(); i++) {
            if (servers.get(i).address.equalsIgnoreCase(address)) return servers.get(i);
        }
        return new ServerInfo(address, address, ServerInfo.ServerType.OTHER);
    }

    /** Joining for a site command: once on its server and in its dimension, the run starts; failing, the site hears why. */
    void tickJoinCommand() {
        JoinCommand join = joinCommand;
        if (mc.world == null) {
            Screen screen = mc.currentScreen;
            if (screen instanceof ConnectScreen || screen instanceof DownloadingTerrainScreen) {
                join.connecting = true;
                return;
            }
            if (screen instanceof DisconnectedScreen && join.connecting) {
                String reason = ExplorerReports.disconnectReason(screen).replace('\n', ' ').strip();
                failJoin(join, "Couldn't join %s: %s".formatted(join.server, reason.isEmpty() ? "no reason given" : reason));
            } else if (join.connecting) {
                failJoin(join, "Joining %s was cancelled in game".formatted(join.server));
            } else if (System.currentTimeMillis() - join.since > JOIN_START_MS) {
                failJoin(join, "Couldn't start joining %s".formatted(join.server));
            }
            return;
        }
        join.connecting = true;
        if (mc.player == null) return;
        ServerInfo server = mc.getCurrentServerEntry();
        if (server == null || !server.address.equalsIgnoreCase(join.server)) {
            failJoin(join, "Joined %s instead of %s".formatted(server == null ? "a singleplayer world" : server.address, join.server));
            return;
        }
        if (mc.currentScreen instanceof DownloadingTerrainScreen) return;
        String dimension = AreaExplorer.fileSafe(mc.world.getRegistryKey().getValue().getPath());
        if (!dimension.equals(join.dimension)) {
            // A queue or a lobby, or the player is elsewhere: waits for as long as we're on the server
            join.readyTicks = 0;
            if (!join.waitReported) {
                join.waitReported = true;
                String text = "On %s in %s - starting once in %s (a queue?)".formatted(join.server, FindsArchive.prettyName(dimension), FindsArchive.prettyName(join.dimension));
                explorer.info(text + ".");
                if (!join.id.isEmpty()) AreaExplorer.COMMANDS.set(join.site, join.id, SiteCommands.State.ACCEPTED, text);
                syncLiveSite();
            }
            return;
        }
        if (++join.readyTicks < JOIN_SETTLE_TICKS) return;
        joinCommand = null;
        runSiteCommand(join.site, join.id, join.command);
    }

    void failJoin(JoinCommand join, String reason) {
        joinCommand = null;
        explorer.warning("%s - the site's command is turned down.", reason);
        AreaExplorer.log("Site command %s: %s", join.id, reason);
        if (!join.id.isEmpty()) AreaExplorer.COMMANDS.set(join.site, join.id, SiteCommands.State.REJECTED, reason);
        if (mc.world != null && mc.player != null) syncLiveSite();
        else checkInFromMenu();
    }

    void rejectSiteCommand(String site, String id, String reason) {
        if (!id.isEmpty()) AreaExplorer.COMMANDS.set(site, id, SiteCommands.State.REJECTED, reason);
        syncLiveSite();
    }

    /** The site command whose run this is, told how it went: {@code ended} lets it go, a stop keeps it to carry on. */
    void reportSiteCommand(SiteCommands.State state, String reason, boolean ended) {
        String site = siteTarget();
        String id = site == null ? null : AreaExplorer.COMMANDS.current(site);
        if (id == null) return;
        AreaExplorer.COMMANDS.set(site, id, state, reason.replace("(highlight)", "").replace("(default)", "").strip());
        if (ended) AreaExplorer.COMMANDS.setCurrent(null, null);
        syncLiveSite();
    }

    /** The site scope of the server and dimension we're in, remembered for when we're off the server. */
    SiteSync.Scope siteScope() {
        if (mc.world != null && (mc.getCurrentServerEntry() != null || mc.isInSingleplayer())) lastSiteScope = archiveSpot().scope();
        return lastSiteScope;
    }

    /**
     * A line in the site's run log (with site-sync on): level info / success / warn / error, a kind
     * (start, disconnect, rejoin...) and what happened, with where the player is - or was dropped.
     * Sent right away, on the files thread; kept for later if the site can't be reached.
     */
    void siteEvent(String level, String type, String message) {
        String site = siteTarget();
        SiteSync.Scope scope = site == null ? null : siteScope();
        if (scope == null) return;
        Integer x = null, y = null, z = null;
        if (mc.player != null && mc.world != null) {
            x = (int) Math.floor(mc.player.getX());
            y = (int) Math.floor(mc.player.getY());
            z = (int) Math.floor(mc.player.getZ());
        } else if (explorer.reconnecting) {
            x = (int) Math.floor(explorer.leftX);
            z = (int) Math.floor(explorer.leftZ);
        }
        String text = message.replace("(highlight)", "").replace("(default)", "").strip();
        JsonObject event = SiteSync.event(System.currentTimeMillis(), level, type, text, mc.getSession().getUsername(), x, y, z);
        String token = explorer.siteToken.get().trim();
        AreaExplorer.FILES.execute(() -> {
            AreaExplorer.SITE.addEvent(scope, event);
            boolean sent = AreaExplorer.SITE.flushEvents(site, token, problem -> {
                AreaExplorer.FILE_LOG.warn("Site: " + problem);
                mc.execute(() -> explorer.warning("Site: %s", problem));
            });
            // Off: no half-minute sync takes it later
            if (!sent) mc.execute(() -> {
                if (!explorer.isActive()) retrySite();
            });
        });
    }

    /** Keeps Xaero's map of this server going to the site: every dimension it has a map of. */
    void syncMap(String site, String token, SiteSync.Scope scope) {
        if (!explorer.mapSync.get() || !explorer.xaero) {
            AreaExplorer.MAP.stop();
            return;
        }
        if (scope == null) {
            // Off the server: what's drawn of it still goes
            AreaExplorer.MAP.finish();
            return;
        }
        List<MapSync.Target> targets = new ArrayList<>();
        for (XaeroMapFolders.CacheFolder folder : XaeroMapFolders.cacheFolders()) {
            targets.add(new MapSync.Target(scope.server(), folder.dimension(), folder.folder()));
        }
        if (targets.isEmpty()) return; // Xaero hasn't worked the world out yet: next time
        AreaExplorer.MAP.update(site, token, targets,
            problem -> {
                AreaExplorer.FILE_LOG.warn("Site map: " + problem);
                mc.execute(() -> explorer.warning("Site: %s", problem));
            },
            message -> {
                AreaExplorer.FILE_LOG.info(message);
                mc.execute(() -> explorer.report(message));
            });
    }

    /** How the run is going, for the site's live card. */
    JsonObject siteStatus() {
        JsonObject status = new JsonObject();
        status.addProperty("player", mc.getSession().getUsername());
        status.addProperty("phase", explorer.phase.name());
        status.addProperty("mode", explorer.rescan && explorer.phase != AreaExplorer.Phase.SPIRAL ? "Rescan" : explorer.mode.get().name());
        status.addProperty("paused", explorer.paused);
        status.addProperty("x", (int) Math.floor(mc.player.getX()));
        status.addProperty("y", (int) Math.floor(mc.player.getY()));
        status.addProperty("z", (int) Math.floor(mc.player.getZ()));
        status.addProperty("yaw", mc.player.getYaw());
        if (explorer.area != null && explorer.phase != AreaExplorer.Phase.SPIRAL && explorer.phase != AreaExplorer.Phase.IDLE) {
            status.addProperty("percent", explorer.explored.size() * 100.0 / explorer.area.total());
            JsonObject box = new JsonObject();
            box.addProperty("minX", explorer.area.minCX() * 16);
            box.addProperty("minZ", explorer.area.minCZ() * 16);
            box.addProperty("maxX", explorer.area.maxCX() * 16 + 15);
            box.addProperty("maxZ", explorer.area.maxCZ() * 16 + 15);
            if (explorer.sectors != null) box.add("sectors", siteSectors());
            status.add("area", box);
            if (explorer.coverage != null && explorer.showFlown.get()) addCoverage(status);
        }
        int eta = explorer.phase == AreaExplorer.Phase.IDLE ? -1 : explorer.estimateWork.etaSeconds();
        if (eta >= 0) status.addProperty("etaSeconds", eta);
        JsonObject found = new JsonObject();
        found.addProperty("bases", explorer.basesFound);
        found.addProperty("signs", explorer.savedSigns.size());
        found.addProperty("items", explorer.savedItems.size());
        status.add("runFinds", found);
        return status;
    }

    /**
     * The sector grid for the site's run card: one letter per cell, row by row from the north-west:
     * a current, n next, c finished, d deferred, s skipped, o still to do. Large grids send the counts only.
     */
    JsonObject siteSectors() {
        JsonObject grid = new JsonObject();
        grid.addProperty("size", explorer.sectors.size());
        grid.addProperty("cols", explorer.sectors.columns());
        grid.addProperty("rows", explorer.sectors.rows());
        grid.addProperty("originX", explorer.sectors.originX() * 16);
        grid.addProperty("originZ", explorer.sectors.originZ() * 16);
        grid.addProperty("done", explorer.sectors.visited());
        grid.addProperty("count", explorer.sectors.total());
        grid.addProperty("deferred", explorer.sectors.deferredCount());
        grid.addProperty("skipped", explorer.sectors.skippedCount());
        grid.addProperty("reach", explorer.reach);
        if (explorer.sectors.total() > 4096) return grid;
        StringBuilder cells = new StringBuilder(explorer.sectors.total());
        for (int row = 0; row < explorer.sectors.rows(); row++) {
            for (int column = 0; column < explorer.sectors.columns(); column++) {
                int index = explorer.sectors.indexAt(column, row);
                cells.append(index == explorer.sectors.currentIndex() ? 'a' : index == explorer.sectors.plannedNextIndex() ? 'n' : switch (explorer.sectors.state(index)) {
                    case COMPLETED -> 'c';
                    case DEFERRED -> 'd';
                    case SKIPPED -> 's';
                    case OPEN -> 'o';
                });
            }
        }
        grid.addProperty("cells", cells.toString());
        return grid;
    }

    /**
     * The flown cells for the site's map: when they've changed (at most every 5 s) and every half
     * minute anyway, as a live status can be dropped for a newer one before it goes. Its version alone otherwise.
     */
    void addCoverage(JsonObject status) {
        long now = System.nanoTime();
        boolean changed = explorer.coverage.version() != explorer.coverageSentVersion && now - coverageSentNanos >= COVERAGE_SITE_MIN_NANOS;
        if (!changed && now - coverageSentNanos < COVERAGE_SITE_RESEND_NANOS) {
            status.addProperty("coverageVersion", explorer.coverageSentVersion);
            return;
        }
        explorer.coverageSentVersion = explorer.coverage.version();
        coverageSentNanos = now;
        JsonObject grid = new JsonObject();
        grid.addProperty("version", explorer.coverage.version());
        grid.addProperty("cell", explorer.coverage.cell());
        grid.addProperty("minCX", explorer.coverage.area().minCX());
        grid.addProperty("minCZ", explorer.coverage.area().minCZ());
        grid.addProperty("cols", explorer.coverage.cols());
        grid.addProperty("rows", explorer.coverage.rows());
        grid.addProperty("bits", explorer.coverage.encode());
        status.add("coverage", grid);
    }

    /** Writes every all-finds file with anything new (on the files thread): ones of other dimensions too, and with no world. */
    void flushArchive() {
        List<String> order = new ArrayList<>();
        for (Item item : explorer.savedItemKinds.get()) order.add(ExplorerFinds.itemName(item));
        AreaExplorer.FILES.execute(() -> {
            for (FindsArchive archive : ARCHIVES.values()) {
                archive.setItemOrder(order);
                if (!archive.isDirty()) continue;
                try {
                    archive.write();
                } catch (IOException e) {
                    AreaExplorer.FILE_LOG.error("Writing the all finds file failed", e);
                }
            }
        });
    }
}
