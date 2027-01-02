package dev.onfocus.addon.explore;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.onfocus.addon.xaero.XaeroMapFolders.MapWorld;
import dev.onfocus.addon.xaero.XaeroRegionMerge;

import java.io.File;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.FileTime;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The player's own PC's side of sharing: takes the markers and Xaero's map straight from the PC
 * that explores ({@link ShareServer}).
 * <p>
 * The markers go to the game thread, which puts them in this PC's groups. The region files are
 * downloaded to {@code .minecraft/onfocus/shared/<server>/inbox} and merged into this PC's map
 * chunk by chunk ({@link XaeroRegionMerge}) - only while the game isn't on that server, as Xaero
 * keeps what it has drawn in memory and would write over them; so the new ground shows from the
 * next time the server is joined. What's taken is remembered: nothing comes twice.
 * <p>
 * The three - the other PC, this one and the site - keep one set of markers: one taken out here is
 * taken out on the other PC ({@code POST /markers/removed}), and so on the site; one taken out
 * there (on the site too) is taken out here. Which waypoint here each marker of the other PC's went
 * to is kept for that ({@code markers-local.tsv}), by its block: renamed or moved to another set
 * here, it's the same one.
 * <p>
 * The site answers like a second PC too, with the map its own bots draw as they fly ({@link #forSite}):
 * only the map then, kept in a folder of its own.
 * <p>
 * Runs on a thread of its own; {@link #update} and {@link #stop} may be called from any thread.
 */
public final class ShareClient {
    private static final Pattern INBOX_FILE = Pattern.compile("^(-?\\d+)_(-?\\d+)\\.zip$");
    private static final long IDLE_MS = 30_000;
    private static final long RETRY_MS = 60_000;
    /** The other PC's map list is asked for this often: it's every region it has. */
    private static final long REGIONS_REFRESH_MS = 2 * 60_000;
    /** After leaving a server, Xaero gets this long to finish saving its map before files are merged into it. */
    private static final long AFTER_LEAVING_MS = 15_000;
    private static final Duration TIMEOUT = Duration.ofSeconds(60);
    /**
     * Off the server, downloading stops after this many regions to let what's downloaded go into the
     * map: time off it is short, and a whole map's worth would take all of it.
     */
    private static final int DOWNLOAD_BATCH = 300;
    /** More is waiting to be downloaded: the next round comes right after. */
    private static final long MORE_MS = 1_000;
    /** A region of the other PC's this much (and a quarter) bigger than this PC's has more of the map than this one. */
    private static final long MUCH_BIGGER_BYTES = 8192;
    /** Merging this many regions or more is said in chat as it goes. */
    private static final int PROGRESS_EVERY = 2000;

    /** A marker the other PC has: the group it's in there, its name and initials; its colour there (0xRRGGBB), -1 from a build that doesn't say. */
    public record Shared(String group, String name, String initials, int x, int y, int z, int rgb) {
        String key(String dimension) {
            return dimension + " " + name + " " + x + " " + y + " " + z;
        }
    }

    /** A waypoint here: its name and block. */
    public record Local(String name, int x, int y, int z) {}

    /** A marker of the other PC's taken here: its dimension and block there, and the waypoint here it is (null: none). */
    private record Mapped(String dimension, int x, int y, int z, Local local) {}

    /**
     * Where things stand, from the game thread: the other PC ({@code host:port}) and the secret; the
     * server the game is on (null off one), where Xaero keeps its map, and the dimensions it keeps
     * waypoints for. Run on {@code onGameThread}: {@code addMarkers} puts markers of a dimension in
     * Xaero and says which waypoint here each is (one already here: that one) - null if it couldn't;
     * {@code findMarkers} only says which waypoint here each is; {@code localMarkers} is every
     * waypoint of the server here by dimension (null: none to tell); {@code removeMarkers} takes
     * waypoints of a dimension out - false if it couldn't. {@code info} is said to the player,
     * {@code log} only written down: what comes every few minutes.
     */
    public record Config(String address, String secret, String server, MapWorld map, Set<String> markerDimensions,
                         Function<String, Function<List<Shared>, Map<Shared, Local>>> addMarkers,
                         Function<String, Function<List<Shared>, Map<Shared, Local>>> findMarkers,
                         Supplier<Map<String, List<Local>>> localMarkers,
                         Function<String, Function<List<Local>, Boolean>> removeMarkers, Executor onGameThread,
                         Consumer<String> problem, Consumer<String> info, Consumer<String> log) {}

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(15)).build();
    /** Two of these may have something for the same map: one at a time puts it in. */
    private static final Object MERGING = new Object();
    /** The site's routes answer as a second PC's do, under this. */
    private static final String SITE_PATH = "/api/area-explorer/mod/share";

    private final Path root;
    /** Takes from the site, not from a second PC. */
    private final boolean site;
    private volatile Config config;
    private Thread thread;
    /** When each server's map list was last asked for. */
    private final Map<String, Long> regionsAskedAt = new HashMap<>();
    private String lastServer;
    /** The server the player was told, this time on it, that the map taken shows from the next join. */
    private volatile String toldOn;
    private long leftAt;
    private String lastProblem;

    public ShareClient(Path root) {
        this(root, false);
    }

    private ShareClient(Path root, boolean site) {
        this.root = root;
        this.site = site;
    }

    /** Takes the map the site's bots draw: its address and token stand for the other PC's and the secret. */
    public static ShareClient forSite(Path root) {
        return new ShareClient(root, true);
    }

    /** Starts, or carries on with this config: a new server or address is taken up right away. */
    public synchronized void update(Config next) {
        Config previous = config;
        String was = previous != null ? previous.server() : lastServer;
        if (was != null && !was.equals(next.server())) {
            leftAt = System.currentTimeMillis();
            toldOn = null;
        }
        if (next.server() != null) lastServer = next.server();
        config = next;
        if (thread == null || !thread.isAlive()) {
            thread = new Thread(this::run, site ? "OnFocus bots' map" : "OnFocus sharing");
            thread.setDaemon(true);
            thread.start();
        } else if (previous == null || changed(previous, next)) {
            notifyAll();
        }
    }

    public synchronized void stop() {
        config = null;
        notifyAll();
    }

    /** Whether what's taken from where differs: not just the markers' dimensions or the map. */
    private static boolean changed(Config a, Config b) {
        return !a.address().equals(b.address()) || !a.secret().equals(b.secret()) || !Objects.equals(a.server(), b.server());
    }

    /** The round under way is to stop: sharing stopped, or set up differently. */
    private boolean stale(Config current) {
        Config now = config;
        return now == null || changed(current, now);
    }

    private void run() {
        while (true) {
            Config current;
            synchronized (this) {
                current = config;
                if (current == null) {
                    thread = null;
                    return;
                }
            }
            long pause;
            try {
                pause = round(current);
            } catch (InterruptedException e) {
                return;
            } catch (RuntimeException e) {
                report(current, "taking from the other PC failed (" + e + "), trying again in a bit");
                pause = RETRY_MS;
            }
            synchronized (this) {
                if (stale(current)) continue; // new settings: at them right away
                try {
                    wait(pause);
                } catch (InterruptedException e) {
                    return;
                }
            }
        }
    }

    /**
     * One go at everything; how long to wait before the next. What's downloaded already goes into
     * Xaero's map first: off the server is the only time it can, and a long download mustn't use it up.
     */
    private long round(Config current) throws InterruptedException {
        long pause = IDLE_MS;
        boolean soon = false, more = false;
        List<String> servers = new ArrayList<>();
        File[] folders = root.toFile().listFiles(File::isDirectory);
        if (folders != null) {
            for (File folder : folders) {
                List<String> lines = ShareFiles.readLines(folder.toPath().resolve("map.txt"));
                if (lines.size() >= 3) servers.add(lines.get(0));
            }
        }
        for (String server : servers) {
            if (stale(current)) return 0;
            if (mayMerge(current, server)) applyRegions(current, server);
            else if (!server.equals(current.server())) soon = true; // just left: in a moment
        }
        if (current.server() != null) {
            if (current.map() != null) ShareFiles.rememberMap(root, current.server(), current.map());
            if (!site) pause = Math.max(pause, takeMarkers(current));
        }
        for (String server : servers) {
            if (stale(current)) return 0;
            if (System.currentTimeMillis() - regionsAskedAt.getOrDefault(server, 0L) < REGIONS_REFRESH_MS) continue;
            long wait = downloadRegions(current, server);
            if (wait == IDLE_MS) regionsAskedAt.put(server, System.currentTimeMillis());
            if (wait == MORE_MS) soon = more = true;
            else pause = Math.max(pause, wait);
            if (mayMerge(current, server)) applyRegions(current, server);
        }
        if (pause == IDLE_MS) lastProblem = null;
        return soon ? Math.min(pause, more ? MORE_MS : AFTER_LEAVING_MS) : pause;
    }

    /** The game isn't on the server, nor just left it (Xaero may still be saving its map): its map can be merged into. */
    private boolean mayMerge(Config current, String server) {
        if (server.equals(current.server())) return false;
        return !server.equals(lastServer) || System.currentTimeMillis() - leftAt >= AFTER_LEAVING_MS;
    }

    // ---- Markers ----

    /**
     * The markers taken out on the other PC, out here too; the ones taken out here, told to it; then
     * its markers of each dimension this PC has waypoints in, but those taken before.
     */
    private long takeMarkers(Config current) throws InterruptedException {
        HttpResponse<String> response = get(current, "/markers", current.server());
        if (response == null) return RETRY_MS;
        if (response.statusCode() != 200) return failed(current, response.statusCode());
        JsonObject answer = JsonParser.parseString(response.body()).getAsJsonObject();
        Path folder = ShareFiles.serverFolder(root, current.server());
        Path file = folder.resolve("markers-taken.tsv");
        Path localFile = folder.resolve("markers-local.tsv");
        Map<String, Long> taken = ShareFiles.readNumbers(file);
        Map<String, Mapped> here = readLocal(localFile);

        long pause = removeTakenOut(current, answer, here, localFile);
        if (pause != IDLE_MS) return pause;
        pause = tellTakenOut(current, here, localFile);
        if (pause != IDLE_MS) return pause;

        Map<String, List<Shared>> byDimension = new LinkedHashMap<>();
        Map<String, List<Shared>> unmapped = new LinkedHashMap<>();
        for (JsonElement element : answer.getAsJsonArray("markers")) {
            JsonArray m = element.getAsJsonArray();
            String dimension = m.get(0).getAsString();
            if (!current.markerDimensions().contains(dimension)) continue; // never there on this PC: Xaero has nowhere to put it yet
            Shared marker = new Shared(m.get(1).getAsString(), m.get(2).getAsString(), m.get(3).getAsString(),
                m.get(4).getAsInt(), m.get(5).getAsInt(), m.get(6).getAsInt(), m.size() > 7 ? m.get(7).getAsInt() : -1);
            if (!taken.containsKey(marker.key(dimension))) byDimension.computeIfAbsent(dimension, d -> new ArrayList<>()).add(marker);
            // Taken before which waypoints here were kept: looked for once
            else if (!here.containsKey(spotKey(dimension, marker.x(), marker.y(), marker.z()))) unmapped.computeIfAbsent(dimension, d -> new ArrayList<>()).add(marker);
        }
        for (var entry : byDimension.entrySet()) {
            if (stale(current)) return 0;
            List<Shared> markers = entry.getValue();
            Map<Shared, Local> added = onGame(current, () -> current.addMarkers().apply(entry.getKey()).apply(markers));
            if (added == null) return RETRY_MS; // left the server meanwhile, say: next time
            long now = System.currentTimeMillis();
            for (Shared marker : markers) {
                taken.put(marker.key(entry.getKey()), now);
                here.put(spotKey(entry.getKey(), marker.x(), marker.y(), marker.z()),
                    new Mapped(entry.getKey(), marker.x(), marker.y(), marker.z(), added.get(marker)));
            }
            ShareFiles.writeNumbers(file, taken);
            writeLocal(localFile, here);
        }
        for (var entry : unmapped.entrySet()) {
            if (stale(current)) return 0;
            List<Shared> markers = entry.getValue();
            Map<Shared, Local> found = onGame(current, () -> current.findMarkers().apply(entry.getKey()).apply(markers));
            if (found == null) return RETRY_MS;
            for (Shared marker : markers) {
                here.put(spotKey(entry.getKey(), marker.x(), marker.y(), marker.z()),
                    new Mapped(entry.getKey(), marker.x(), marker.y(), marker.z(), found.get(marker)));
            }
            writeLocal(localFile, here);
        }
        return IDLE_MS;
    }

    /** The other PC's markers taken out there (or on the site): their waypoints here go too. */
    private long removeTakenOut(Config current, JsonObject answer, Map<String, Mapped> here, Path localFile) throws InterruptedException {
        if (!answer.has("removed") || !answer.get("removed").isJsonArray()) return IDLE_MS; // a build before: it doesn't say
        Map<String, List<String>> byDimension = new LinkedHashMap<>();
        boolean changed = false;
        for (JsonElement element : answer.getAsJsonArray("removed")) {
            JsonArray r = element.getAsJsonArray();
            String key = spotKey(r.get(0).getAsString(), r.get(1).getAsInt(), r.get(2).getAsInt(), r.get(3).getAsInt());
            Mapped mapped = here.get(key);
            if (mapped == null) continue;
            if (mapped.local() == null) {
                here.remove(key);
                changed = true;
            } else if (current.markerDimensions().contains(mapped.dimension())) {
                byDimension.computeIfAbsent(mapped.dimension(), d -> new ArrayList<>()).add(key);
            }
        }
        int removed = 0;
        for (var entry : byDimension.entrySet()) {
            if (stale(current)) return 0;
            List<Local> locals = new ArrayList<>();
            for (String key : entry.getValue()) locals.add(here.get(key).local());
            Boolean done = onGame(current, () -> current.removeMarkers().apply(entry.getKey()).apply(locals));
            if (!Boolean.TRUE.equals(done)) {
                if (changed) writeLocal(localFile, here);
                return RETRY_MS;
            }
            for (String key : entry.getValue()) here.remove(key);
            removed += locals.size();
            changed = true;
        }
        if (changed) writeLocal(localFile, here);
        if (removed > 0) say(current, "Took out (highlight)%d(default) markers taken out on the other PC or the site.".formatted(removed));
        return IDLE_MS;
    }

    /** The waypoints the other PC's markers went to that are gone from here: the other PC takes those markers out too. */
    private long tellTakenOut(Config current, Map<String, Mapped> here, Path localFile) throws InterruptedException {
        if (here.isEmpty()) return IDLE_MS;
        Map<String, List<Local>> present = onGame(current, current.localMarkers());
        // Xaero not loaded, or nothing at all: nothing told
        if (present == null || present.values().stream().allMatch(List::isEmpty)) return IDLE_MS;
        Map<String, Set<String>> blocks = new HashMap<>();
        present.forEach((dimension, locals) -> {
            Set<String> set = new HashSet<>();
            for (Local local : locals) set.add(local.x() + " " + local.z());
            blocks.put(dimension, set);
        });
        List<String> gone = new ArrayList<>();
        JsonArray list = new JsonArray();
        for (var entry : here.entrySet()) {
            Mapped mapped = entry.getValue();
            Set<String> there = blocks.get(mapped.dimension());
            if (mapped.local() == null || there == null) continue; // no waypoint here, or Xaero has nothing of that dimension now
            // By the column: a waypoint found here already may stand at another height
            if (there.contains(mapped.local().x() + " " + mapped.local().z())) continue;
            gone.add(entry.getKey());
            JsonArray m = new JsonArray();
            m.add(mapped.dimension());
            m.add(mapped.x());
            m.add(mapped.y());
            m.add(mapped.z());
            list.add(m);
        }
        if (gone.isEmpty()) return IDLE_MS;
        // Most of a dimension's gone at once: Xaero lost its waypoints here (wiped, reinstalled), they weren't taken out
        Map<String, int[]> perDimension = new HashMap<>(); // mapped, gone
        for (Mapped mapped : here.values()) {
            if (mapped.local() != null) perDimension.computeIfAbsent(mapped.dimension(), d -> new int[2])[0]++;
        }
        for (String key : gone) perDimension.get(here.get(key).dimension())[1]++;
        List<String> lost = new ArrayList<>();
        for (int i = gone.size() - 1; i >= 0; i--) {
            int[] counts = perDimension.get(here.get(gone.get(i)).dimension());
            if (counts[1] > MarkerDeletions.MASS_LOSS && counts[1] * 2 > counts[0]) {
                lost.add(gone.get(i));
                list.remove(i);
                gone.remove(i);
            }
        }
        if (!lost.isEmpty()) {
            for (String key : lost) here.remove(key);
            writeLocal(localFile, here);
            say(current, "(highlight)%d(default) markers from the other PC are gone from Xaero here at once - taken as Xaero losing them, not as taken out: they stay on the other PC and the site.".formatted(lost.size()));
        }
        if (gone.isEmpty()) return IDLE_MS;
        JsonObject body = new JsonObject();
        body.add("markers", list);
        HttpResponse<String> told = post(current, "/markers/removed", current.server(), body.toString());
        if (told == null) return RETRY_MS;
        if (told.statusCode() == 405) {
            report(current, "the other PC's OnFocus is older and doesn't take markers taken out here - update it there");
            return RETRY_MS;
        }
        if (told.statusCode() != 200) return failed(current, told.statusCode());
        for (String key : gone) here.remove(key);
        writeLocal(localFile, here);
        current.log().accept("Told the other PC of " + gone.size() + " markers taken out here: they go there and on the site too.");
        return IDLE_MS;
    }

    private static String spotKey(String dimension, int x, int y, int z) {
        return dimension + " " + x + " " + y + " " + z;
    }

    // markers-local.tsv: "dimension x y z" of the other PC's marker, then "name x y z" of the waypoint
    // here, or "-" for none - tab-separated

    private static Map<String, Mapped> readLocal(Path file) {
        Map<String, Mapped> here = new LinkedHashMap<>();
        for (String line : ShareFiles.readLines(file)) {
            String[] parts = line.split("\t", -1);
            try {
                if (parts.length == 5 && parts[4].equals("-")) {
                    Mapped mapped = new Mapped(parts[0], Integer.parseInt(parts[1]), Integer.parseInt(parts[2]), Integer.parseInt(parts[3]), null);
                    here.put(spotKey(mapped.dimension(), mapped.x(), mapped.y(), mapped.z()), mapped);
                } else if (parts.length == 8) {
                    Local local = new Local(parts[4], Integer.parseInt(parts[5]), Integer.parseInt(parts[6]), Integer.parseInt(parts[7]));
                    Mapped mapped = new Mapped(parts[0], Integer.parseInt(parts[1]), Integer.parseInt(parts[2]), Integer.parseInt(parts[3]), local);
                    here.put(spotKey(mapped.dimension(), mapped.x(), mapped.y(), mapped.z()), mapped);
                }
            } catch (NumberFormatException ignored) {
                // A line from something else: skipped
            }
        }
        return here;
    }

    private static void writeLocal(Path file, Map<String, Mapped> here) {
        StringBuilder text = new StringBuilder();
        for (Mapped mapped : here.values()) {
            text.append(mapped.dimension()).append('\t').append(mapped.x()).append('\t').append(mapped.y()).append('\t').append(mapped.z()).append('\t');
            Local local = mapped.local();
            if (local == null) text.append('-');
            else text.append(local.name().replaceAll("[\\t\\r\\n]+", " ")).append('\t').append(local.x()).append('\t').append(local.y()).append('\t').append(local.z());
            text.append('\n');
        }
        ShareFiles.writeText(file, text.toString());
    }

    /** What the game thread gives back, or null if it didn't within half a minute (or failed). */
    private static <T> T onGame(Config current, Supplier<T> task) throws InterruptedException {
        try {
            return CompletableFuture.supplyAsync(task, current.onGameThread()).get(30, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            throw e;
        } catch (Exception e) {
            return null;
        }
    }

    // ---- Map regions ----

    /** The other PC's regions of the server newer than taken before, into the inbox. */
    private long downloadRegions(Config current, String server) throws InterruptedException {
        HttpResponse<String> response = get(current, "/regions", server);
        if (response == null) return RETRY_MS;
        if (response.statusCode() != 200) return failed(current, response.statusCode());
        Path folder = ShareFiles.serverFolder(root, server);
        Path takenFile = folder.resolve("regions-taken.tsv");
        Map<String, Long> taken = ShareFiles.readNumbers(takenFile);
        retakeOldFormat(server, folder, taken, takenFile);
        MapWorld map = ShareFiles.readMap(root, server);
        Path comparedFile = folder.resolve("regions-compared.tsv");
        Map<String, Long> compared = ShareFiles.readNumbers(comparedFile);
        boolean comparedMore = false;
        List<JsonArray> due = new ArrayList<>();
        for (JsonElement element : JsonParser.parseString(response.body()).getAsJsonObject().getAsJsonArray("regions")) {
            JsonArray r = element.getAsJsonArray();
            if (!ShareFiles.DIMENSIONS.contains(r.get(0).getAsString())) continue;
            String key = regionKey(r);
            long modified = r.get(3).getAsLong();
            if (modified > taken.getOrDefault(key, 0L)) {
                due.add(r);
            } else if (map != null && r.size() > 4 && compared.getOrDefault(key, 0L) != modified) {
                // Taken already, yet this PC's map of it is much smaller than the other PC's: it didn't go
                // in (a format it couldn't be merged in, then), so it's taken again - once for each drawing
                compared.put(key, modified);
                comparedMore = true;
                File local = map.regionFolder(r.get(0).getAsString()).resolve(r.get(1).getAsInt() + "_" + r.get(2).getAsInt() + ".zip").toFile();
                if (local.isFile() && r.get(4).getAsLong() > local.length() * 5 / 4 + MUCH_BIGGER_BYTES) due.add(r);
            }
        }
        if (comparedMore) ShareFiles.writeNumbers(comparedFile, compared);
        due.sort(Comparator.comparingLong((JsonArray r) -> r.get(3).getAsLong()).reversed());
        int got = 0;
        for (JsonArray r : due) {
            if (stale(current)) break;
            if (got >= DOWNLOAD_BATCH && !server.equals(current.server())) break; // the map first
            String dimension = r.get(0).getAsString();
            int x = r.get(1).getAsInt(), z = r.get(2).getAsInt();
            HttpResponse<byte[]> file;
            try {
                file = http.send(request(current, "/regions/" + dimension + "/" + x + "/" + z, server), HttpResponse.BodyHandlers.ofByteArray());
            } catch (IOException | IllegalArgumentException e) {
                report(current, "can't reach the other PC at " + current.address() + " (" + e.getClass().getSimpleName() + "), trying again in a bit");
                break;
            }
            if (file.statusCode() == 404) continue; // gone meanwhile
            if (file.statusCode() != 200) return failed(current, file.statusCode());
            try {
                Path inbox = folder.resolve("inbox").resolve(dimension);
                Files.createDirectories(inbox);
                Path temp = inbox.resolve(x + "_" + z + ".part");
                Files.write(temp, file.body());
                // Dated when the other PC drew it: newer than this PC's map of it, its chunks go over this one's
                Files.setLastModifiedTime(temp, FileTime.fromMillis(r.get(3).getAsLong()));
                Files.move(temp, inbox.resolve(x + "_" + z + ".zip"), StandardCopyOption.REPLACE_EXISTING);
                taken.put(regionKey(r), r.get(3).getAsLong());
                if (++got % 50 == 0) ShareFiles.writeNumbers(takenFile, taken);
            } catch (IOException e) {
                report(current, "couldn't keep a region from the other PC (" + e.getMessage() + ")");
                break;
            }
        }
        if (got > 0) {
            ShareFiles.writeNumbers(takenFile, taken);
            Config now = config;
            boolean onIt = now != null && server.equals(now.server());
            String took = "Took (highlight)%d(default) regions of the map of %s from the other PC".formatted(got, server);
            // Said once a join: they come every few minutes. Off the server, merging them says it
            if (onIt && !server.equals(toldOn)) {
                toldOn = server;
                say(current, took + "; more come as the other PC explores. They go into Xaero's map once you're off the server (the main menu will do), and show from the next join.");
            } else {
                current.log().accept(worded(took).replace("(highlight)", "").replace("(default)", "") + ".");
            }
        }
        if (got < due.size()) return stale(current) ? RETRY_MS : MORE_MS;
        return IDLE_MS;
    }

    /**
     * Regions taken before while this PC's map of them was in an older format were passed over, and
     * remembered as taken: once, they're forgotten, so they come again and replace it ({@link #applyRegions}).
     */
    private void retakeOldFormat(String server, Path folder, Map<String, Long> taken, Path takenFile) {
        Path done = folder.resolve("old-format-retaken");
        if (Files.exists(done)) return;
        MapWorld map = ShareFiles.readMap(root, server);
        if (map == null) return;
        int forgotten = 0;
        for (var it = taken.keySet().iterator(); it.hasNext(); ) {
            String[] key = it.next().split(" ");
            if (key.length != 3 || !ShareFiles.DIMENSIONS.contains(key[0])) continue;
            File local = map.regionFolder(key[0]).resolve(key[1] + "_" + key[2] + ".zip").toFile();
            try {
                if (local.isFile() && XaeroRegionMerge.version(local) != XaeroRegionMerge.FORMAT) {
                    it.remove();
                    forgotten++;
                }
            } catch (IOException ignored) {
                // Unreadable: left as it is
            }
        }
        if (forgotten > 0) ShareFiles.writeNumbers(takenFile, taken);
        ShareFiles.writeText(done, forgotten + "\n");
    }

    private static String regionKey(JsonArray r) {
        return r.get(0).getAsString() + " " + r.get(1).getAsInt() + " " + r.get(2).getAsInt();
    }

    private void applyRegions(Config current, String server) {
        synchronized (MERGING) {
            mergeRegions(current, server);
        }
    }

    /** Merges the downloaded regions into Xaero's map of the server, and drops the textures Xaero has of them so it draws them again. */
    private void mergeRegions(Config current, String server) {
        MapWorld map = ShareFiles.readMap(root, server);
        if (map == null) return;
        Path folder = ShareFiles.serverFolder(root, server);
        Map<String, File[]> inbox = new LinkedHashMap<>();
        int waiting = 0;
        for (String dimension : ShareFiles.DIMENSIONS) {
            File[] files = folder.resolve("inbox").resolve(dimension).toFile().listFiles();
            if (files == null || files.length == 0) continue;
            // Ground this PC has no map of at all first: it's what shows
            String[] have = map.regionFolder(dimension).toFile().list();
            Set<String> mapped = have == null ? Set.of() : Set.of(have);
            Arrays.sort(files, Comparator.comparing((File file) -> mapped.contains(file.getName())));
            inbox.put(dimension, files);
            waiting += files.length;
        }
        if (waiting == 0) return;
        boolean backlog = waiting >= PROGRESS_EVERY;
        if (backlog) say(current, "Merging (highlight)%d(default) regions from the other PC into Xaero's map of %s - stay off the server till it's done.".formatted(waiting, server));
        int regions = 0, chunks = 0, skipped = 0, replaced = 0, done = 0;
        for (var entry : inbox.entrySet()) {
            String dimension = entry.getKey();
            File[] caches = map.regionFolder(dimension).toFile().listFiles(file -> file.isDirectory() && file.getName().startsWith("cache_"));
            for (File file : entry.getValue()) {
                // Joined a server meanwhile - this one, maybe: Xaero has its map now. The rest goes next time
                if (stale(current)) {
                    if (regions > 0) say(current, "Merged %d chunks of %d regions into Xaero's map of %s so far; the other %d regions go next time you're off the server.".formatted(
                        chunks, regions, server, waiting - done));
                    return;
                }
                if (++done % PROGRESS_EVERY == 0 && backlog) say(current, "Map from the other PC: %d of %d regions looked at.".formatted(done, waiting));
                Matcher match = INBOX_FILE.matcher(file.getName());
                if (!match.matches()) continue;
                int x = Integer.parseInt(match.group(1)), z = Integer.parseInt(match.group(2));
                Path regionFolder = map.regionFolder(dimension);
                Path target = regionFolder.resolve(x + "_" + z + ".zip");
                Path temp = regionFolder.resolve(x + "_" + z + ".zip.onfocus");
                try {
                    Files.createDirectories(regionFolder);
                    int added;
                    if (!Files.exists(target)) {
                        Files.copy(file.toPath(), temp, StandardCopyOption.REPLACE_EXISTING);
                        Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING);
                        added = XaeroRegionMerge.version(target.toFile()) == XaeroRegionMerge.FORMAT ? XaeroRegionMerge.chunks(target.toFile()) : 1;
                    } else if (XaeroRegionMerge.version(target.toFile()) != XaeroRegionMerge.FORMAT || XaeroRegionMerge.version(file) != XaeroRegionMerge.FORMAT) {
                        // One of them is in an older format (an old World Map's), which isn't merged chunk by chunk:
                        // the other PC's replaces this one's if it's in the current one or has more of the map,
                        // and this one's is kept aside in old-format/
                        int theirs = XaeroRegionMerge.chunks(file);
                        if (XaeroRegionMerge.version(file) == XaeroRegionMerge.FORMAT || theirs > XaeroRegionMerge.chunks(target.toFile())) {
                            Path aside = folder.resolve("old-format").resolve(dimension).resolve(x + "_" + z + ".zip");
                            Files.createDirectories(aside.getParent());
                            Files.copy(target, aside, StandardCopyOption.REPLACE_EXISTING);
                            Files.copy(file.toPath(), temp, StandardCopyOption.REPLACE_EXISTING);
                            Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING);
                            added = theirs;
                            replaced++;
                        } else {
                            added = 0;
                            skipped++;
                        }
                    } else if (file.lastModified() > target.toFile().lastModified()) {
                        // Drawn on the other PC since this one's was saved - ground drawn again, maybe: its
                        // chunks go over this one's, which only fills in what it lacks
                        Files.deleteIfExists(temp);
                        XaeroRegionMerge.Result merged = XaeroRegionMerge.merge(file, target.toFile(), temp.toFile());
                        if (merged.added() == 0) Files.copy(file.toPath(), temp, StandardCopyOption.REPLACE_EXISTING);
                        Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING);
                        added = merged.total() - merged.added();
                    } else {
                        Files.deleteIfExists(temp);
                        added = XaeroRegionMerge.merge(target.toFile(), file, temp.toFile()).added();
                        if (added > 0) Files.move(temp, target, StandardCopyOption.REPLACE_EXISTING);
                    }
                    if (added > 0) {
                        dropCache(caches, x, z);
                        regions++;
                        chunks += added;
                    }
                    Files.delete(file.toPath());
                } catch (IOException | RuntimeException e) {
                    report(current, "couldn't merge region " + x + ", " + z + " from the other PC into Xaero's map (" + e.getMessage() + ")");
                    try {
                        // A broken download is fetched again
                        Files.delete(file.toPath());
                        Files.deleteIfExists(temp);
                        Path takenFile = folder.resolve("regions-taken.tsv");
                        Map<String, Long> taken = ShareFiles.readNumbers(takenFile);
                        taken.remove(dimension + " " + x + " " + z);
                        ShareFiles.writeNumbers(takenFile, taken);
                    } catch (IOException ignored) {
                    }
                }
            }
        }
        if (regions > 0) {
            say(current, "Merged (highlight)%d(default) chunks in (highlight)%d(default) regions from the other PC into Xaero's map of %s%s.".formatted(
                chunks, regions, server,
                (replaced > 0 ? " (%d regions in an older map format replaced, the old ones kept in onfocus/shared)".formatted(replaced) : "")
                    + (skipped > 0 ? " (%d regions in an older map format with less of the map left out)".formatted(skipped) : "")));
        }
    }

    /** Xaero's textures of a region, in every cache folder: without them it draws the region again from the merged file. */
    private static void dropCache(File[] caches, int x, int z) throws IOException {
        if (caches == null) return;
        for (File cache : caches) {
            Files.deleteIfExists(cache.toPath().resolve(x + "_" + z + ".xwmc"));
            Files.deleteIfExists(cache.toPath().resolve(x + "_" + z + ".xwmc.outdated"));
        }
    }

    // ---- HTTP ----

    private HttpRequest request(Config current, String path, String server) {
        String address = current.address().replaceAll("/+$", "");
        // The site's is as it's set (https, usually); the other PC speaks plain HTTP
        String base = site ? address + SITE_PATH : "http://" + address.replaceFirst("^https?://", "");
        return HttpRequest.newBuilder(URI.create(base + path + "?server=" + URLEncoder.encode(server, StandardCharsets.UTF_8)))
            .timeout(TIMEOUT)
            .header("Authorization", "Bearer " + current.secret())
            .GET()
            .build();
    }

    /** A JSON body sent; the answer, or null when the other PC couldn't be reached (said once). */
    private HttpResponse<String> post(Config current, String path, String server, String body) throws InterruptedException {
        String address = current.address().replaceFirst("^https?://", "").replaceAll("/+$", "");
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create("http://" + address + path + "?server=" + URLEncoder.encode(server, StandardCharsets.UTF_8)))
                .timeout(TIMEOUT)
                .header("Authorization", "Bearer " + current.secret())
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8))
                .build();
            return http.send(request, HttpResponse.BodyHandlers.ofString());
        } catch (IllegalArgumentException e) {
            report(current, "take-from isn't a valid address: " + current.address());
            return null;
        } catch (IOException e) {
            report(current, "can't reach the other PC at " + current.address() + " (" + e.getClass().getSimpleName() + "), trying again in a bit");
            return null;
        }
    }

    /** The answer, or null when the other PC couldn't be reached (said once). */
    private HttpResponse<String> get(Config current, String path, String server) throws InterruptedException {
        try {
            return http.send(request(current, path, server), HttpResponse.BodyHandlers.ofString());
        } catch (IllegalArgumentException e) {
            report(current, (site ? "site-url" : "take-from") + " isn't a valid address: " + current.address());
            return null;
        } catch (IOException e) {
            report(current, "can't reach the other PC at " + current.address() + " (" + e.getClass().getSimpleName() + "), trying again in a bit");
            return null;
        }
    }

    private long failed(Config current, int code) {
        if (site && code == 401) report(current, "the site didn't take the site-token");
        else if (site && code == 404) report(current, "the site has no map of its bots yet: it has to be updated");
        else if (code == 401) report(current, "the other PC didn't take the share-secret - it has to be the same on both");
        else report(current, "the other PC answered " + code + ", trying again in a bit");
        return RETRY_MS;
    }

    private void say(Config current, String message) {
        current.info().accept(worded(message));
    }

    /** A new kind of problem is said once, not every round. */
    private void report(Config current, String message) {
        if (message.equals(lastProblem)) return;
        lastProblem = message;
        current.problem().accept(worded(message));
    }

    private String worded(String message) {
        return !site ? message : message.replace("the other PC explores", "they explore").replace("the other PC", "the site's bots").replace("onfocus/shared)", "onfocus/shared-site)");
    }
}
