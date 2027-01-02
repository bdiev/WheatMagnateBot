package dev.onfocus.addon.modules;

import net.minecraft.item.ItemStack;
import net.minecraft.entity.LivingEntity;
import net.minecraft.entity.EquipmentSlot;
import dev.onfocus.addon.ui.Readiness;
import com.google.gson.JsonObject;
import dev.onfocus.addon.ModuleLog;
import dev.onfocus.addon.OnFocusAddon;
import dev.onfocus.addon.hud.ModuleStatus;
import dev.onfocus.addon.explore.BaseClues;
import dev.onfocus.addon.explore.Banners;
import dev.onfocus.addon.explore.ChunkGrid;
import dev.onfocus.addon.explore.DeferredChunks;
import dev.onfocus.addon.explore.WithheldChunks;
import dev.onfocus.addon.explore.PendingReach;
import dev.onfocus.addon.explore.ProgressEta;
import dev.onfocus.addon.explore.SteadyEta;
import dev.onfocus.addon.explore.ContourPlanner;
import dev.onfocus.addon.explore.Coverage;
import dev.onfocus.addon.explore.CoveragePlanner;
import dev.onfocus.addon.explore.SectorEta;
import dev.onfocus.addon.explore.SectorReach;
import dev.onfocus.addon.explore.SectorTraversal;
import dev.onfocus.addon.explore.SectorPlanner;
import dev.onfocus.addon.explore.CoveragePlanner.Area;
import dev.onfocus.addon.explore.CoveragePlanner.Segment;
import dev.onfocus.addon.explore.FindsArchive;
import dev.onfocus.addon.explore.ItemDetails;
import dev.onfocus.addon.explore.ExplorerDiagnostics;
import dev.onfocus.addon.explore.MapSync;
import dev.onfocus.addon.explore.MarkerDeletions;
import dev.onfocus.addon.explore.NorthExit;
import dev.onfocus.addon.explore.SafetyRetry;
import dev.onfocus.addon.explore.ShareClient;
import dev.onfocus.addon.explore.SiteMarkerColors;
import dev.onfocus.addon.explore.ShareServer;
import dev.onfocus.addon.explore.SiteCommands;
import dev.onfocus.addon.explore.SiteSync;
import dev.onfocus.addon.explore.Territories;
import dev.onfocus.addon.explore.Territories.Territory;
import dev.onfocus.addon.explore.WaypointFollower;
import dev.onfocus.addon.explore.WaypointFollower.Point;
import dev.onfocus.addon.settings.OrderedItemListSetting;
import dev.onfocus.addon.xaero.StaleRegions;
import dev.onfocus.addon.xaero.XaeroMappedChunkScan;
import dev.onfocus.addon.xaero.XaeroWaypoints;
import it.unimi.dsi.fastutil.ints.Int2IntOpenHashMap;
import it.unimi.dsi.fastutil.longs.Long2IntOpenHashMap;
import it.unimi.dsi.fastutil.longs.Long2LongOpenHashMap;
import it.unimi.dsi.fastutil.longs.Long2ObjectOpenHashMap;
import it.unimi.dsi.fastutil.longs.LongArrayList;
import it.unimi.dsi.fastutil.longs.LongOpenHashSet;
import it.unimi.dsi.fastutil.longs.LongSet;
import meteordevelopment.meteorclient.MeteorClient;
import meteordevelopment.meteorclient.events.game.GameLeftEvent;
import meteordevelopment.meteorclient.events.meteor.KeyEvent;
import meteordevelopment.meteorclient.events.entity.EntityAddedEvent;
import meteordevelopment.meteorclient.events.entity.player.BreakBlockEvent;
import meteordevelopment.meteorclient.events.entity.player.PlaceBlockEvent;
import meteordevelopment.meteorclient.events.entity.player.PlayerMoveEvent;
import meteordevelopment.meteorclient.mixininterface.IVec3d;
import meteordevelopment.meteorclient.events.packets.PacketEvent;
import meteordevelopment.meteorclient.gui.GuiTheme;
import meteordevelopment.meteorclient.gui.widgets.WWidget;
import meteordevelopment.meteorclient.gui.widgets.containers.WTable;
import meteordevelopment.meteorclient.gui.widgets.containers.WVerticalList;
import meteordevelopment.meteorclient.gui.widgets.pressable.WButton;
import meteordevelopment.meteorclient.gui.widgets.pressable.WCheckbox;
import meteordevelopment.meteorclient.gui.widgets.pressable.WMinus;
import meteordevelopment.meteorclient.events.world.ChunkDataEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.settings.*;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.utils.misc.Keybind;
import meteordevelopment.meteorclient.utils.misc.input.KeyAction;
import meteordevelopment.meteorclient.utils.render.color.SettingColor;
import meteordevelopment.orbit.EventHandler;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.block.AbstractBannerBlock;
import net.minecraft.block.Block;
import net.minecraft.block.Blocks;
import net.minecraft.block.ShulkerBoxBlock;
import net.minecraft.client.gui.screen.DisconnectedScreen;
import net.minecraft.client.gui.screen.ReconfiguringScreen;
import net.minecraft.client.gui.screen.DownloadingTerrainScreen;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.screen.multiplayer.ConnectScreen;
import net.minecraft.client.network.ClientPlayerEntity;
import net.minecraft.client.network.ServerInfo;
import net.minecraft.entity.Entity;
import net.minecraft.entity.EntityStatuses;
import net.minecraft.network.packet.s2c.play.DeathMessageS2CPacket;
import net.minecraft.network.packet.s2c.play.EntityStatusS2CPacket;
import net.minecraft.entity.ItemEntity;
import net.minecraft.item.Item;
import net.minecraft.item.Items;
import net.minecraft.nbt.NbtCompound;
import net.minecraft.registry.Registries;
import net.minecraft.registry.RegistryKey;
import net.minecraft.text.Text;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.ChunkPos;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.World;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Predicate;

/**
 * Steers the player over a rectangular chunk area (picked with "Explore" in Xaero's World Map
 * right-click menu) so every chunk in it gets loaded, and therefore mapped.
 * <p>
 * {@link ElytraControl} handles takeoff and flight. This module aims the camera and optionally
 * holds the forward key. {@link ElytraKeeper} handles spare elytras.
 * <p>
 * The route is planned up front by {@link CoveragePlanner}, in two phases:
 * <ol>
 * <li>Sweep: parallel strips along the longer side of the area, each flown only where its share
 * of the area is still blank. The whole route is known, and so is the time it takes.</li>
 * <li>Cleanup: once the sweep is flown and the map has caught up, whatever is still blank is
 * picked up in one short tour - up to {@code cleanup-passes} times. What's left after that is
 * reported and given up on.</li>
 * </ol>
 * With Xaero's World Map installed, a chunk only counts as explored once it is drawn on the map:
 * Xaero skips the outer ring of loaded chunks and ones that stream in too late at speed. The map is
 * read in full before the sweep and before each cleanup; in between, chunks around the player are
 * picked up as they get drawn.
 * <p>
 * Strip spacing comes from how wide the map really gets drawn beside a strip. That's measured in
 * flight - from where the player actually flew, not the planned line - and remembered per server
 * and dimension. The width taken is the typical one, so each strip runs down the middle of the blank
 * rows beside it; spots where the map drew less at speed are left for the cleanup. Whenever it
 * changes, the rest of the sweep is re-planned at the new width right away.
 * <p>
 * Rescan ("Rescan" in the map's right-click menu) flies the whole area again in strips, drawn on the
 * map or not, for what changed since: items on the ground, signs, markers and bases are looked for as
 * on any run, and Xaero redraws the chunks it passes. The map says nothing about what's been flown
 * then, so a chunk is done once it's been loaded within the swath width of the player; the cleanup
 * picks up the rest. The width is measured from the chunks loaded across the strip in flight.
 * <p>
 * Spiral mode needs no area and no map: it spirals outwards from wherever the module is turned
 * on, in square rings spaced like the strips, until stopped or a set radius.
 * <p>
 * Auto markers (either mode): every chunk loaded while exploring is checked for the picked blocks -
 * End Portal frames, spawners and so on - and a waypoint (Xaero's Minimap, or Meteor) is dropped on each find, enabled or
 * disabled (markers-enabled). One waypoint per name within {@code marker-spacing}. Markers come in groups -
 * Bases, Items on the ground, End Portals, Shulker Boxes... - each with a colour of its own and, with
 * {@code group-sets}, a Xaero waypoint set of its own (else they all go to {@code marker-list}).
 * Bases are scored on what players leave behind ({@link BaseClues}): blocks of the loaded chunks and
 * entities polled around the player, scored together within {@code base-radius}. With {@code mark-items},
 * items of the picked kinds lying on the ground nearby are marked too, one marker per pile. With
 * {@code mark-pets}, cats and dogs someone has named get a marker each, named after the pet and its owner;
 * with {@code mark-pearls}, thrown ender pearls lying still (a stasis chamber's) get one per bunch.
 * <p>
 * With {@code all-finds-file}, everything found on every run is kept in one file per server and
 * dimension, with no find twice ({@link FindsArchive}).
 * <p>
 * The player's own doing isn't a find: blocks they place during a run (their ender chest, a shulker
 * box) are never marked or scored for a base, and items that drop where they break something are
 * not loot.
 * <p>
 * Signs (either mode): with {@code save-signs}, the text of every sign in the chunks loaded while
 * exploring is written to a file per run under {@code .minecraft/onfocus/signs/<server>/}. With
 * {@code save-items}, items of the picked kinds lying on the ground nearby go into the same file.
 * <p>
 * The module's keybind pauses and resumes instead of turning it off (turning it off from the
 * GUI keeps the area, so enabling it again carries on where it stopped).
 * <p>
 * Flown ground ({@code show-flown}): the part of the area the explorer has flown over this run is
 * coloured on Xaero's World Map and, with {@code site-sync}, on the site's map, until the run ends.
 * <p>
 * Scanned territories: every Area run's ground flown over is kept per server ({@link Territories}),
 * and listed in the module's settings, each shown on Xaero's World Map or hidden. Runs from before
 * that are rebuilt, roughly, from the finds file: the ground around every find was loaded.
 * <p>
 * Site commands ({@code site-commands}): an administrator can pick an area on the site's map and
 * send the mod off to explore or rescan it - the same as Xaero's Explore / Rescan. The mod picks
 * them up with its status uploads, and checks in every few seconds while it's off too.
 * <p>
 * With {@code site-sync}, what happens to the run - started, paused, kicked and why, reconnect attempts,
 * back on the server, totem pops, cleanup passes, done, and every warning - goes to the site's run log.
 * <p>
 * Kicked or dropped from a server, it reconnects ({@code auto-reconnect}) and, once back where it
 * stopped, carries on with the same route and the same sign file. Back in the same dimension but far
 * from that spot (the server put it back where it last had it, or it respawned), it carries on from
 * there after a short wait - or at once with the bind. It runs in the main menu for
 * that: Meteor would otherwise turn it off on leaving. With {@code leave-on-finish} it leaves the
 * server when done.
 * <p>
 * Leaving over a flight problem (the elytra won't open, a stalled climb, terrain ahead, sinking below
 * the cutoff) it comes back by itself after a pause, longer each time in a row. Danger - low health, fire,
 * a totem pop, death, a fall near the ground, no usable elytra - keeps it off the server.
 */
public class AreaExplorer extends Module implements ModuleStatus.Source, Readiness {
    final ExplorerMarkers markerWork = new ExplorerMarkers(this);
    final ExplorerFinds findWork = new ExplorerFinds(this);
    final ExplorerShare shareWork = new ExplorerShare(this);
    final ExplorerSite siteWork = new ExplorerSite(this);
    final ExplorerReturn returnWork = new ExplorerReturn(this);
    final ExplorerSession sessionWork = new ExplorerSession(this);
    final ExplorerReports reportWork = new ExplorerReports(this);
    final ExplorerSectors sectorTour = new ExplorerSectors(this);
    final ExplorerStrips stripWork = new ExplorerStrips(this);
    final ExplorerCleanup cleanupWork = new ExplorerCleanup(this);
    final ExplorerEstimate estimateWork = new ExplorerEstimate(this);

    static final int MAX_MEASURED_RADIUS = 32;
    static final int SCAN_TIMEOUT_TICKS = 600;
    /** Map regions (32 chunks) each side of where the sweep starts read before setting off; the rest is read in flight. */
    private static final int NEAR_REGIONS = 2;
    /** How often chunks around the player are checked against the map. */
    private static final int MAP_CHECK_INTERVAL_TICKS = 20;
    /** Chunks past the view distance checked too: the map draws with a delay, by then we've moved on. */
    private static final int MAP_CHECK_EXTRA = 8;
    /** How often the part of the current strip flown so far gets measured. */
    private static final int MEASURE_INTERVAL_TICKS = 100;
    /** Seconds of flight looked ahead when deciding a point is reached. */
    private static final double TURN_LEAD_SECONDS = 0.4;
    static final double MIN_KNOWN_SPEED = 3; // blocks/s
    /**
     * Ticks after starting (or getting back on the server) before checking the player is flying: by
     * their speed, not the gliding flag - some elytra fly modes keep that off while flying.
     */
    static final int FLIGHT_CHECK_TICKS = 5 * 20;
    int flightCheckTicks;
    /** Flights shorter than this don't update the remembered speed. */
    private static final int MIN_FLIGHT_SECONDS = 60;

    /**
     * Swath width (chunks each side) measured in flight, per server and dimension. The view
     * distance measured at start says little: servers send far more chunks to a player standing
     * still than to one flying past, so strips spaced by it leave wide gaps.
     */
    final Map<String, Integer> learnedReach = new HashMap<>();
    /** Average speed of the last flight, for an estimate before we're moving. */
    double lastFlightSpeed;

    private final SettingGroup sgGeneral = settings.getDefaultGroup();
    private final SettingGroup sgControl = settings.createGroup("Control");
    private final SettingGroup sgMarkers = settings.createGroup("Markers");
    private final SettingGroup sgSigns = settings.createGroup("Signs");
    private final SettingGroup sgReconnect = settings.createGroup("Reconnect");

    final Setting<Boolean> diagnosticLogging = sgGeneral.add(new BoolSetting.Builder()
        .name("diagnostic-logging")
        .description("Records flight, route decisions and loaded/map chunk snapshots in onfocus/logs/area-explorer-diagnostics.jsonl (up to 32 MiB).")
        .defaultValue(true)
        .build()
    );

    final ExplorerDiagnostics diagnostics = new ExplorerDiagnostics(
        FabricLoader.getInstance().getGameDir().resolve("onfocus/logs/area-explorer-diagnostics.jsonl"), FILE_LOG::warn);
    String diagnosticRun = UUID.randomUUID().toString();
    private int diagnosticTicks;
    long diagnosticChunks, diagnosticProgress, diagnosticLastExplored;
    long diagnosticSequence;
    long diagnosticMapRegions, diagnosticMapAdded;

    public enum Mode { Area, Spiral, Sectors }

    /** How Area mode covers the blank ground. */
    public enum Pattern { Contour, Strips }

    /** Sectors mode: what to do with a sector still blank after the cleanup limit. */
    public enum UnfinishedSector { Defer, Pause }

    /** How routine progress (each sector, each cleanup pass) reaches chat: each step, a summary now and then, or not. */
    public enum ChatProgress { Every, Summary, Off }

    /** Sector commands from Xaero's World Map. */
    public enum SectorAction { Next, Skip, Rescan }

    final Setting<Mode> mode = sgGeneral.add(new EnumSetting.Builder<Mode>()
        .name("mode")
        .description("Area: explore a selected rectangle. Sectors (experimental): finish each square, including cleanup, before moving on; works with Explore and Rescan. Spiral: spiral outwards without a selection.")
        .defaultValue(Mode.Area)
        .build()
    );

    final Setting<Pattern> pattern = sgGeneral.add(new EnumSetting.Builder<Pattern>()
        .name("pattern")
        .description("Contour: loops along the edge of the blank ground, each inside the last, spiralling in to its middle - fitted to whatever shape it has. Strips: straight parallel strips across the area.")
        .defaultValue(Pattern.Contour)
        .visible(() -> mode.get() == Mode.Area)
        .build()
    );

    final Setting<Integer> sectorSize = sgGeneral.add(new IntSetting.Builder()
        .name("sector-size")
        .description("Experimental Sectors mode: square size in chunks, on a grid shared by every selection. Applied when starting a new selection; saved runs keep their size. A whole number of strips (2 x reach + 1 chunks each: 30 or 35 for reach 2) wastes no flight.")
        .defaultValue(30)
        .range(8, 256)
        .sliderRange(8, 100)
        .visible(() -> mode.get() == Mode.Sectors)
        .build()
    );

    final Setting<Integer> sectorReachSetting = sgGeneral.add(new IntSetting.Builder()
        .name("sector-reach")
        .description("Sectors mode: chunks loaded to each side of a strip. 0 = auto: one chunk inside the view distance (or the width learned in flight), back to 2 after a sector whose route left gaps, one wider again after three clean sectors.")
        .defaultValue(0)
        .range(0, 12)
        .sliderRange(0, 8)
        .visible(() -> mode.get() == Mode.Sectors)
        .build()
    );

    final Setting<UnfinishedSector> unfinishedSector = sgGeneral.add(new EnumSetting.Builder<UnfinishedSector>()
        .name("unfinished-sector")
        .description("Sectors mode, for a sector still blank after the cleanup passes. Defer: move on, retry it once after every other sector, then skip it and report it at the end. Pause: stop until you press the bind to retry.")
        .defaultValue(UnfinishedSector.Defer)
        .visible(() -> mode.get() == Mode.Sectors)
        .build()
    );

    final Setting<Integer> spiralMaxRadius = sgGeneral.add(new IntSetting.Builder()
        .name("spiral-max-radius")
        .description("Spiral mode stops once it reaches this many blocks from its centre. 0 = until you stop it.")
        .defaultValue(0)
        .range(0, 1_000_000)
        .sliderRange(0, 50_000)
        .visible(() -> mode.get() == Mode.Spiral)
        .build()
    );

    private final Setting<Integer> viewDistance = sgGeneral.add(new IntSetting.Builder()
        .name("view-distance")
        .description("Server view distance in chunks, used to space the sweep strips. 0 = measure it from the chunks currently loaded around you.")
        .defaultValue(0)
        .range(0, 32)
        .sliderRange(0, 16)
        .build()
    );

    private final Setting<Integer> overlap = sgGeneral.add(new IntSetting.Builder()
        .name("strip-overlap")
        .description("Chunks shared by neighbouring strips. Raise it if chunks at the strip edges keep being missed at high speed.")
        .defaultValue(2)
        .range(0, 16)
        .sliderRange(0, 8)
        .visible(() -> mode.get() != Mode.Sectors)
        .build()
    );

    private final Setting<Integer> arriveDistance = sgGeneral.add(new IntSetting.Builder()
        .name("arrive-distance")
        .description("How close (in blocks) counts as reaching a turn point. Grows automatically with speed.")
        .defaultValue(32)
        .range(4, 256)
        .sliderRange(8, 128)
        .build()
    );

    private final Setting<Boolean> useXaeroMap = sgGeneral.add(new BoolSetting.Builder()
        .name("use-xaero-map")
        .description("Before starting, treats chunks already drawn on Xaero's World Map as explored, so only the blank parts are flown.")
        .defaultValue(true)
        .visible(() -> mode.get() != Mode.Spiral)
        .build()
    );

    private final Setting<Integer> redrawAfterDays = sgGeneral.add(new IntSetting.Builder()
        .name("redraw-after-days")
        .description("Ground whose World Map region was last drawn longer ago than this counts as blank and is flown again, so it's drawn anew - here, on the site and on the other PC. Kept per chunk till drawn. 0 = drawn ground always counts.")
        .defaultValue(182)
        .range(0, 3650)
        .sliderRange(0, 730)
        .visible(() -> mode.get() != Mode.Spiral && useXaeroMap.get())
        .onChanged(StaleRegions::setMaxAgeDays)
        .build()
    );

    final Setting<Integer> cleanupPasses = sgGeneral.add(new IntSetting.Builder()
        .name("cleanup-passes")
        .description("Tours over chunks the sweep missed. Area gives up after this limit; Sectors defers the sector or pauses, as unfinished-sector says.")
        .defaultValue(2)
        .range(0, 5)
        .sliderRange(0, 5)
        .visible(() -> mode.get() != Mode.Spiral)
        .build()
    );

    final Setting<Integer> flightSpeed = sgGeneral.add(new IntSetting.Builder()
        .name("flight-speed")
        .description("Your elytra fly speed in blocks/s, for the time estimates. 0 = measure it in flight.")
        .defaultValue(64)
        .range(0, 1000)
        .sliderRange(0, 200)
        .build()
    );

    private final Setting<Boolean> useElytraKeeper = sgGeneral.add(new BoolSetting.Builder()
        .name("elytra-keeper")
        .description("Turns on Elytra Keeper while exploring (spare elytra swaps, reopening after a stall) and off again afterwards.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> pauseOnBind = sgGeneral.add(new BoolSetting.Builder()
        .name("bind-pauses")
        .description("The module's keybind pauses / resumes exploring instead of turning the module off. Turn it off from the GUI.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Keybind> pauseKey = sgGeneral.add(new KeybindSetting.Builder()
        .name("pause-keybind")
        .description("Separate key to pause / resume exploring.")
        .defaultValue(Keybind.none())
        .action(this::onPauseKey)
        .build()
    );

    private final Setting<Boolean> notify = sgGeneral.add(new BoolSetting.Builder()
        .name("notify")
        .description("Sends chat messages on start, phase changes and completion.")
        .defaultValue(true)
        .build()
    );

    private final Setting<ChatProgress> chatProgress = sgGeneral.add(new EnumSetting.Builder<ChatProgress>()
        .name("chat-progress")
        .description("Routine progress in chat - each sector started, each sweep and cleanup pass: Every one, a Summary every summary-minutes (where it's got to, time left, what's found), or Off. It all goes to the log file either way; finds, start, finish and problems are said as before.")
        .defaultValue(ChatProgress.Summary)
        .visible(notify::get)
        .build()
    );

    private final Setting<Integer> summaryMinutes = sgGeneral.add(new IntSetting.Builder()
        .name("summary-minutes")
        .description("How often chat-progress Summary says where the run has got to.")
        .defaultValue(15)
        .min(1)
        .sliderRange(5, 60)
        .visible(() -> notify.get() && chatProgress.get() == ChatProgress.Summary)
        .build()
    );

    private final Setting<Boolean> showOnMap = sgGeneral.add(new BoolSetting.Builder()
        .name("show-on-map")
        .description("Keeps the area being explored highlighted on Xaero's World Map while the module is on.")
        .defaultValue(true)
        .visible(() -> mode.get() != Mode.Spiral)
        .build()
    );

    private final Setting<SettingColor> mapColor = sgGeneral.add(new ColorSetting.Builder()
        .name("map-color")
        .description("Fill colour of the area on the World Map.")
        .defaultValue(new SettingColor(80, 200, 255, 60))
        .visible(() -> mode.get() != Mode.Spiral && showOnMap.get())
        .build()
    );

    private final Setting<Boolean> showSectorGrid = sgGeneral.add(new BoolSetting.Builder()
        .name("show-sector-grid")
        .description("Draws sectors on Xaero's World Map: the current one outlined in gold, the next dashed, finished ones tinted green, deferred ones orange and skipped ones red with their blank chunks. Right-click a sector to work it next, skip it or rescan it.")
        .defaultValue(true)
        .visible(() -> mode.get() == Mode.Sectors && showOnMap.get())
        .build()
    );

    final Setting<Boolean> showFlown = sgGeneral.add(new BoolSetting.Builder()
        .name("show-flown")
        .description("Colours the part of the area already flown over this run on Xaero's World Map (and the site's map with site-sync). Gone once the run ends.")
        .defaultValue(true)
        .visible(() -> mode.get() != Mode.Spiral)
        .build()
    );

    private final Setting<SettingColor> flownColor = sgGeneral.add(new ColorSetting.Builder()
        .name("flown-color")
        .description("Colour of the ground already flown over on the World Map.")
        .defaultValue(new SettingColor(255, 170, 40, 70))
        .visible(() -> mode.get() != Mode.Spiral && showFlown.get())
        .build()
    );

    private final Setting<Boolean> showTerritories = sgGeneral.add(new BoolSetting.Builder()
        .name("show-territories")
        .description("Colours the ground scanned on earlier runs on Xaero's World Map - the territories ticked in the list below.")
        .defaultValue(true)
        .build()
    );

    private final Setting<SettingColor> territoryColor = sgGeneral.add(new ColorSetting.Builder()
        .name("territory-color")
        .description("Colour of the scanned territories on the World Map.")
        .defaultValue(new SettingColor(90, 220, 120, 55))
        .visible(showTerritories::get)
        .build()
    );

    private final Setting<Double> rotationSpeed = sgControl.add(new DoubleSetting.Builder()
        .name("rotation-speed")
        .description("Maximum yaw change per tick, in degrees.")
        .defaultValue(12)
        .range(1, 180)
        .sliderRange(1, 45)
        .build()
    );

    final Setting<Boolean> holdForward = sgControl.add(new BoolSetting.Builder()
        .name("hold-forward")
        .description("Holds the forward key while exploring (needed by control-style elytra fly modes).")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> lockPitch = sgControl.add(new BoolSetting.Builder()
        .name("lock-pitch")
        .description("Also forces the camera pitch. Leave off if your elytra fly mode manages pitch itself.")
        .defaultValue(false)
        .build()
    );

    private final Setting<Double> pitch = sgControl.add(new DoubleSetting.Builder()
        .name("pitch")
        .description("Pitch to hold when lock-pitch is on.")
        .defaultValue(0)
        .range(-90, 90)
        .sliderRange(-90, 90)
        .visible(lockPitch::get)
        .build()
    );

    /**
     * What the auto markers look for: the waypoint name, the group it goes in, its look, and the blocks
     * that give it away. An End Portal is its frame or the portal itself: some have had the frame broken off. A banner only
     * when a player made it: the designs structures generate with aren't marked. Default colours are Xaero's own, a different one per group: Xaero only has 16.
     */
    enum Marker {
        END_PORTAL("End Portal", "End Portals", "diamond", new SettingColor(85, 255, 85), true, b -> b == Blocks.END_PORTAL_FRAME || b == Blocks.END_PORTAL),
        NETHER_PORTAL("Nether Portal", "Nether Portals", "circle", new SettingColor(170, 0, 170), false, b -> b == Blocks.NETHER_PORTAL),
        SPAWNER("Spawner", "Spawners", "skull", new SettingColor(255, 0, 0), false, b -> b == Blocks.SPAWNER),
        TRIAL_CHAMBER("Trial Chamber", "Trial Chambers", "triangle", new SettingColor(255, 170, 0), false, b -> b == Blocks.TRIAL_SPAWNER || b == Blocks.VAULT),
        ANCIENT_CITY("Ancient City", "Ancient Cities", "skull", new SettingColor(0, 170, 170), false, b -> b == Blocks.REINFORCED_DEEPSLATE),
        END_CITY("End City", "End Cities", "star", new SettingColor(85, 85, 255), false, b -> b == Blocks.PURPUR_BLOCK || b == Blocks.PURPUR_PILLAR),
        END_GATEWAY("End Gateway", "End Gateways", "circle", new SettingColor(0, 170, 0), false, b -> b == Blocks.END_GATEWAY),
        SHULKER(FindsArchive.PLACED_SHULKER, "Shulker Boxes", "square", new SettingColor(255, 85, 255), false, b -> b instanceof ShulkerBoxBlock),
        BANNER("Banner", "Banners", "triangle", new SettingColor(85, 255, 255), true, b -> b instanceof AbstractBannerBlock);

        final String title, group, icon;
        final SettingColor color;
        final boolean enabledByDefault;
        final Predicate<Block> blocks;

        Marker(String title, String group, String icon, SettingColor color, boolean enabledByDefault, Predicate<Block> blocks) {
            this.title = title;
            this.group = group;
            this.icon = icon;
            this.color = color;
            this.enabledByDefault = enabledByDefault;
            this.blocks = blocks;
        }

        String settingName() {
            return "mark-" + name().toLowerCase(Locale.ROOT).replace('_', '-');
        }

        String colorSettingName() {
            return name().toLowerCase(Locale.ROOT).replace('_', '-') + "-color";
        }
    }

    static final String BASES_GROUP = "Bases", ITEMS_GROUP = "Items on the ground", PETS_GROUP = "Named Pets", PEARLS_GROUP = "Thrown Pearls", CUSTOM_GROUP = "Custom Blocks";
    /** Markers an administrator put on the site's map: a Xaero set of their own whatever group-sets says, coloured as made there, always shown. */
    static final String SITE_GROUP = "Site Markers";

    final Setting<Boolean> autoMarkers = sgMarkers.add(new BoolSetting.Builder()
        .name("auto-markers")
        .description("Scans every chunk loaded while exploring and drops a waypoint on the places picked below (End Portal, spawners...).")
        .defaultValue(false)
        .build()
    );

    /** Where the markers go. */
    public enum MarkerTarget { Xaero, Meteor }

    final Setting<MarkerTarget> markerTarget = sgMarkers.add(new EnumSetting.Builder<MarkerTarget>()
        .name("marker-target")
        .description("Xaero: Xaero's Minimap waypoints, shown on Xaero's World Map (falls back to Meteor without the Minimap). Meteor: Meteor's waypoints.")
        .defaultValue(MarkerTarget.Xaero)
        .visible(autoMarkers::get)
        .build()
    );

    final Setting<Boolean> groupSets = sgMarkers.add(new BoolSetting.Builder()
        .name("group-sets")
        .description("Puts each group in a Xaero waypoint set of its own: Bases, Items on the ground, End Portals, Shulker Boxes... Off: all in marker-list.")
        .defaultValue(true)
        .visible(() -> autoMarkers.get() && markerTarget.get() == MarkerTarget.Xaero)
        .build()
    );

    final Setting<String> markerListName = sgMarkers.add(new StringSetting.Builder()
        .name("marker-list")
        .description("Xaero waypoint set the markers go into, kept apart from your own waypoints. Created if missing.")
        .defaultValue("Area Explorer")
        .visible(() -> autoMarkers.get() && markerTarget.get() == MarkerTarget.Xaero && !groupSets.get())
        .build()
    );

    final Setting<Boolean> markersEnabled = sgMarkers.add(new BoolSetting.Builder()
        .name("markers-enabled")
        .description("Adds the markers as enabled waypoints (shown in the world and on the minimap). Off: added disabled, turned on by hand when one's needed.")
        .defaultValue(false)
        .visible(autoMarkers::get)
        .build()
    );

    final Map<Marker, Setting<Boolean>> markerToggles = new EnumMap<>(Marker.class);
    final Map<Marker, Setting<SettingColor>> markerColors = new EnumMap<>(Marker.class);

    {
        for (Marker marker : Marker.values()) {
            Setting<Boolean> toggle = sgMarkers.add(new BoolSetting.Builder()
                .name(marker.settingName())
                .description("Marks " + marker.title + " finds.")
                .defaultValue(marker.enabledByDefault)
                .visible(autoMarkers::get)
                .build()
            );
            markerToggles.put(marker, toggle);
            markerColors.put(marker, sgMarkers.add(ExplorerMarkers.colorSetting(marker.colorSettingName(), marker.group, marker.color, () -> autoMarkers.get() && toggle.get())));
        }
    }

    final Setting<List<Block>> customMarkerBlocks = sgMarkers.add(new BlockListSetting.Builder()
        .name("custom-blocks")
        .description("Other blocks to mark; the waypoint is named after the block.")
        .visible(autoMarkers::get)
        .build()
    );

    final Setting<SettingColor> customColor = sgMarkers.add(ExplorerMarkers.colorSetting("custom-blocks-color", CUSTOM_GROUP,
        new SettingColor(255, 255, 255), () -> autoMarkers.get() && !customMarkerBlocks.get().isEmpty()));

    final Setting<Boolean> markItems = sgMarkers.add(new BoolSetting.Builder()
        .name("mark-items")
        .description("Marks the items picked in Signs > items lying on the ground near you. Items lying together get one marker, named after what's there: elytra first, then shulker boxes, netherite armour and the rest.")
        .defaultValue(false)
        .visible(autoMarkers::get)
        .build()
    );

    final Setting<SettingColor> itemsColor = sgMarkers.add(ExplorerMarkers.colorSetting("items-color", ITEMS_GROUP,
        new SettingColor(85, 255, 255), () -> autoMarkers.get() && markItems.get()));

    final Setting<Boolean> markPets = sgMarkers.add(new BoolSetting.Builder()
        .name("mark-pets")
        .description("Marks cats and dogs someone has named, one marker per pet, with whose it is like Meteor's Entity Owner tells: \"Cat: Whiskers (Steve)\", \"Dog: Rex\".")
        .defaultValue(true)
        .visible(autoMarkers::get)
        .build()
    );

    final Setting<SettingColor> petsColor = sgMarkers.add(ExplorerMarkers.colorSetting("pets-color", PETS_GROUP,
        new SettingColor(255, 85, 85), () -> autoMarkers.get() && markPets.get()));

    final Setting<Boolean> markPearls = sgMarkers.add(new BoolSetting.Builder()
        .name("mark-pearls")
        .description("Marks thrown ender pearls lying still - a stasis chamber's - one marker per bunch, with who threw them when the game knows: \"Pearls ×3 (Steve)\". Pearls flying past aren't marked.")
        .defaultValue(true)
        .visible(autoMarkers::get)
        .build()
    );

    final Setting<SettingColor> pearlsColor = sgMarkers.add(ExplorerMarkers.colorSetting("pearls-color", PEARLS_GROUP,
        new SettingColor(0, 170, 170), () -> autoMarkers.get() && markPearls.get()));

    final Setting<Integer> markerSpacing = sgMarkers.add(new IntSetting.Builder()
        .name("marker-spacing")
        .description("A find within this many blocks of a waypoint with the same name doesn't get its own (one structure = one marker).")
        .defaultValue(128)
        .range(1, 4096)
        .sliderRange(16, 512)
        .visible(autoMarkers::get)
        .build()
    );

    final Setting<Boolean> markBases = sgMarkers.add(new BoolSetting.Builder()
        .name("mark-bases")
        .description("Marks places players have left their mark on as Base #1, Base #2... Each is scored on what's there: ender chests, beacons, shulkers, map art, chest rooms, farms, tamed animals, stasis chambers...")
        .defaultValue(true)
        .visible(autoMarkers::get)
        .build()
    );

    final Setting<SettingColor> basesColor = sgMarkers.add(ExplorerMarkers.colorSetting("bases-color", BASES_GROUP,
        new SettingColor(255, 255, 85), () -> autoMarkers.get() && markBases.get()));

    final Setting<Integer> firstBaseNumber = sgMarkers.add(new IntSetting.Builder()
        .name("first-base-number")
        .description("Minimum number for a newly discovered base in this profile. With site-sync, numbering also continues after the site's highest number. Set a number above 1 to use local numbering if the site is unavailable.")
        .defaultValue(1)
        .range(1, Integer.MAX_VALUE)
        .noSlider()
        .visible(() -> autoMarkers.get() && markBases.get())
        .build()
    );

    final Setting<Integer> baseScore = sgMarkers.add(new IntSetting.Builder()
        .name("base-score")
        .description("Score a place needs to be marked as a base. An ender chest is 10, a beacon 15, a shulker box 8, a double chest 3, a framed map 4. Lower finds more, villages and dungeons included.")
        .defaultValue(20)
        .range(BaseClues.MIN_BASE_SCORE, 500)
        .sliderRange(10, 100)
        .visible(() -> autoMarkers.get() && markBases.get())
        .build()
    );

    final Setting<Boolean> basesToFile = sgMarkers.add(new BoolSetting.Builder()
        .name("bases-to-file")
        .description("Also writes each base, with what it was scored on, to the finds file (the one signs go to).")
        .defaultValue(true)
        .visible(() -> autoMarkers.get() && markBases.get())
        .build()
    );

    final Setting<Integer> baseRadius = sgMarkers.add(new IntSetting.Builder()
        .name("base-radius")
        .description("How far, in blocks, the things that make up one base are scored together.")
        .defaultValue(32)
        .range(4, 256)
        .sliderRange(8, 128)
        .visible(() -> autoMarkers.get() && markBases.get())
        .build()
    );

    final Setting<Boolean> saveSigns = sgSigns.add(new BoolSetting.Builder()
        .name("save-signs")
        .description("Writes the text of every sign (hanging ones too) in the chunks loaded while exploring to a text file: .minecraft/onfocus/signs/<server>/, one file per run.")
        .defaultValue(false)
        .build()
    );

    final Setting<Boolean> signsInChat = sgSigns.add(new BoolSetting.Builder()
        .name("signs-in-chat")
        .description("Also shows each sign found in chat.")
        .defaultValue(false)
        .visible(saveSigns::get)
        .build()
    );

    final Setting<Boolean> saveItems = sgSigns.add(new BoolSetting.Builder()
        .name("save-items")
        .description("Also writes the items picked below that lie on the ground near you while exploring to the same file as the signs.")
        .defaultValue(false)
        .build()
    );

    final Setting<List<Item>> savedItemKinds = sgSigns.add(new OrderedItemListSetting.Builder()
        .name("items")
        .description("Items on the ground worth writing down (save-items) or marking (Markers > mark-items). The file lists them in this order: move them with the arrows.")
        .visible(() -> saveItems.get() || markerWork.markingItems())
        .build()
    );

    final Setting<Boolean> itemsInChat = sgSigns.add(new BoolSetting.Builder()
        .name("items-in-chat")
        .description("Also shows each item found in chat.")
        .defaultValue(false)
        .visible(saveItems::get)
        .build()
    );

    final Setting<Boolean> allFinds = sgSigns.add(new BoolSetting.Builder()
        .name("all-finds-file")
        .description("Also keeps everything found on every run in one file per server and dimension, nothing twice: 'ALL FINDS - overworld.txt' to read and 'all-finds_overworld.csv' for a spreadsheet. The finds files of earlier runs are taken into it.")
        .defaultValue(true)
        .build()
    );

    private final SettingGroup sgSite = settings.createGroup("Site");

    final Setting<Boolean> siteSync = sgSite.add(new BoolSetting.Builder()
        .name("site-sync")
        .description("Sends the finds (from the all-finds file, the earlier ones too) and how the run is going to the WheatMagnateBot site's Area Explorer section.")
        .defaultValue(false)
        .build()
    );

    final Setting<Boolean> siteFavorites = sgSite.add(new BoolSetting.Builder()
        .name("site-favorites")
        .description("Keeps a Xaero waypoint set, Favorites, the same as the finds administrators starred on the site: starred ones put in, unstarred taken out. Needs only site-url and site-token - not site-sync, nothing is uploaded.")
        .defaultValue(true)
        .build()
    );

    final Setting<Integer> nearestFavorites = sgSite.add(new IntSetting.Builder()
        .name("nearest-favorites")
        .description("Shows only this many of the Favorites set's waypoints, the nearest to you, and hides the rest; it follows as you fly. 0 shows them all.")
        .defaultValue(3)
        .range(0, 100)
        .sliderRange(0, 10)
        .visible(siteFavorites::get)
        .build()
    );

    final Setting<Boolean> unstarVisited = sgSite.add(new BoolSetting.Builder()
        .name("unstar-visited")
        .description("A favorite you've been at (within 48 blocks, at any height) loses its star on the site, and so its waypoint here. A run exploring an area over one doesn't count.")
        .defaultValue(true)
        .visible(siteFavorites::get)
        .build()
    );

    final Setting<Boolean> botsMap = sgSite.add(new BoolSetting.Builder()
        .name("bots-map")
        .description("Takes the map the site's Area Explorer bots draw into your own Xaero's World Map, chunk by chunk. It goes in while you're off the server and shows from the next join. Needs site-url and site-token - not site-sync, nothing is uploaded.")
        .defaultValue(true)
        .build()
    );

    final Setting<String> siteUrl = sgSite.add(new StringSetting.Builder()
        .name("site-url")
        .description("The site's address, e.g. https://wheat.example.com")
        .defaultValue("")
        .visible(() -> siteSync.get() || siteFavorites.get() || botsMap.get())
        .build()
    );

    final Setting<String> siteToken = sgSite.add(new StringSetting.Builder()
        .name("site-token")
        .description("The token an admin made on the site (Area Explorer > Mod Tokens). It lets this PC upload; keep it to yourself.")
        .defaultValue("")
        .visible(() -> siteSync.get() || siteFavorites.get() || botsMap.get())
        .build()
    );

    final Setting<Boolean> siteCommands = sgSite.add(new BoolSetting.Builder()
        .name("site-commands")
        .description("Lets an administrator on the site pick an area on its map and send you off to explore or rescan it. The mod checks in every few seconds for that, even while it's off.")
        .defaultValue(true)
        .visible(siteSync::get)
        .build()
    );

    final Setting<Boolean> mapSync = sgSite.add(new BoolSetting.Builder()
        .name("map-sync")
        .description("Also sends Xaero's World Map of this server to the site - every dimension, what was explored before too, then each region again as it gets drawn - so the site shows it. Needs Xaero's World Map.")
        .defaultValue(true)
        .visible(siteSync::get)
        .build()
    );

    private final SettingGroup sgShare = settings.createGroup("Share with your PC");

    /** Off; Serve: this PC explores (a VDS) and gives its markers and map; Take: the player's own PC takes them in. */
    public enum ShareMode { Off, Serve, Take }

    final Setting<ShareMode> shareMode = sgShare.add(new EnumSetting.Builder<ShareMode>()
        .name("share-mode")
        .description("Serve: on the PC that explores (a VDS), gives your other PC this game's markers, with the group each is in, and Xaero's World Map files, straight from here. Take: on your own PC, takes them in - the markers into your groups here, the map merged into Xaero's chunk by chunk.")
        .defaultValue(ShareMode.Off)
        .build()
    );

    final Setting<Integer> sharePort = sgShare.add(new IntSetting.Builder()
        .name("share-port")
        .description("The port your other PC connects to. Open it in the VDS's firewall (TCP).")
        .defaultValue(25590)
        .range(1024, 65535)
        .noSlider()
        .visible(() -> shareMode.get() == ShareMode.Serve)
        .build()
    );

    final Setting<String> takeFrom = sgShare.add(new StringSetting.Builder()
        .name("take-from")
        .description("The PC that serves: its address and share-port, e.g. 203.0.113.5:25590.")
        .defaultValue("")
        .visible(() -> shareMode.get() == ShareMode.Take)
        .build()
    );

    final Setting<String> shareSecret = sgShare.add(new StringSetting.Builder()
        .name("share-secret")
        .description("A password of your own, the same on both PCs: nobody without it gets anything.")
        .defaultValue("")
        .visible(() -> shareMode.get() != ShareMode.Off)
        .build()
    );

    final Setting<Boolean> autoReconnect = sgReconnect.add(new BoolSetting.Builder()
        .name("auto-reconnect")
        .description("Kicked or dropped from the server while exploring: reconnects and carries on with the same area and the same sign file. Leaving by hand still stops it.")
        .defaultValue(true)
        .build()
    );

    final Setting<Integer> reconnectDelay = sgReconnect.add(new IntSetting.Builder()
        .name("reconnect-delay")
        .description("Seconds to wait before each reconnect attempt.")
        .defaultValue(10)
        .range(1, 600)
        .sliderRange(1, 60)
        .visible(autoReconnect::get)
        .build()
    );

    final Setting<Integer> reconnectAttempts = sgReconnect.add(new IntSetting.Builder()
        .name("reconnect-attempts")
        .description("Failed attempts in a row before giving up and stopping. 0 = keep trying.")
        .defaultValue(0)
        .range(0, 1000)
        .sliderRange(0, 50)
        .visible(autoReconnect::get)
        .build()
    );

    private final Setting<Boolean> leaveOnTotemPop = sgReconnect.add(new BoolSetting.Builder()
        .name("leave-on-totem-pop")
        .description("A totem of yours pops while exploring (paused too): leaves the server at once and doesn't reconnect. The run is saved, so turning the module on later carries on.")
        .defaultValue(true)
        .build()
    );

    final Setting<Boolean> leaveOnFinish = sgReconnect.add(new BoolSetting.Builder()
        .name("leave-on-finish")
        .description("Leaves the server once the area is explored (or the spiral reaches its max radius).")
        .defaultValue(true)
        .build()
    );

    /** Leave the server at this health or less; damage above it is only reported. */
    static final float SAFETY_HEALTH = 14;
    private static final long DAMAGE_REPORT_INTERVAL_MS = 60_000L;
    private long damageReportedAt;
    NorthExit northExit;
    double lastSafetyY = Double.NaN;
    double takeoffPeakY = Double.NaN;
    boolean startedElytraControl;
    boolean rejoinFlightStarted;
    String pendingSafetyLeave;
    /** The pending leave is for good; otherwise it comes back after a pause. */
    boolean pendingLeaveFinal;
    final SafetyRetry safetyRetry = new SafetyRetry();
    /** Seconds to wait before the first attempt after a flight problem; 0 after a kick. */
    int retryPauseSeconds;
    private boolean startedAutoTotem;
    int elsewhereTicks;

    /** Dropped from the server and waiting to get back; everything else is kept as it was. */
    boolean reconnecting;
    ServerInfo lastRunServer;
    ServerInfo reconnectServer;
    RegistryKey<World> leftDimension;
    double leftX, leftZ;
    int reconnectTicks, reconnectTries, rejoinTicks;
    /** The map read before the sweep was still going when we were dropped: it starts over on return. */
    boolean rescanOnReturn;

    /**
     * The run stopped before it was done (paused and the game closed, turned off, dropped from the
     * server), saved per server: turning the module on again carries on with it, after a restart too.
     */
    private static final int SESSION_SAVE_INTERVAL_TICKS = 1200;
    private int sessionSaveTicks;
    /** Turned on from the map's "Explore": starts afresh rather than carrying on with the saved run. */
    private boolean freshStart;
    /** Explored chunks of the saved run, for start() to take - only saved without Xaero's map. */
    long[] restoredExplored;
    /** The saved run's flight so far, for resetFlightState to start from. */
    int restoredActiveTicks;
    double restoredFlightDistance;
    static final DateTimeFormatter SIGN_DATE_TIME = DateTimeFormatter.ofPattern("dd.MM.yyyy HH:mm");
    /** Lines the boxes up under the coordinates of their entry. */
    static final String SIGN_INDENT = "      ";
    /** Signs already written this run, so a chunk loaded twice doesn't repeat them. */
    final LongOpenHashSet savedSigns = new LongOpenHashSet();
    /** Item entities already written this run; the server keeps an entity's UUID across chunk reloads. */
    final Set<UUID> savedItems = new HashSet<>();
    /** How many of each item were found (whole stacks counted), for the file name. */
    final Map<Item, Integer> itemCounts = new HashMap<>();
    /** The file name without the item counts in front. */
    String fileBaseName;
    int itemCheckTicks;
    /** The file's signs so far. It's written whole each time, so the items stay in a section of their own under the signs. */
    final StringBuilder signLog = new StringBuilder();
    /** Items found, in the order found; written sorted by {@link #itemRank}. */
    final List<FoundItem> foundItems = new ArrayList<>();

    /** {@code details}: what's on it and in it (see {@link ItemDetails#of}), written on the line under it. */
    record FoundItem(Item item, BlockPos pos, String what, LocalTime time, String details) {}
    String fileHeader;
    /** This run's file, made on the first sign or item found. */
    Path signFile;
    boolean signWriteFailed;
    /** Finds not in the run's file yet: it's written whole, so at most every {@link #FOUND_FILE_INTERVAL_TICKS}, not on each find. */
    boolean foundFileDirty;
    int foundFileTicks;
    static final ExecutorService FILES = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "Area Explorer files");
        thread.setDaemon(true);
        return thread;
    });
    /** Uploads to the site; only used on {@link #FILES}, like the archives. */
    static final SiteSync SITE = new SiteSync();
    /**
     * Writes and deletes of the saved run, in order: a run with a lot of finds is megabytes of
     * gzipped NBT, which held the game up for a second on every save. Its own thread, so a slow
     * upload on {@link #FILES} doesn't hold a save (or a read waiting for one) up.
     */
    static final ExecutorService SESSION_FILES = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "Area Explorer saved run");
        thread.setDaemon(true);
        return thread;
    });
    /** The last write or delete queued on {@link #SESSION_FILES}: the ones before it are done when it is. */
    static CompletableFuture<Void> sessionFileWork = CompletableFuture.completedFuture(null);
    static {
        // The files thread is a daemon: a save queued just before the game closes still gets written
        Runtime.getRuntime().addShutdownHook(new Thread(ExplorerSession::awaitSessionFiles, "Area Explorer saved run on exit"));
    }
    /** Sends Xaero's map to the site, on a thread of its own. */
    static final MapSync MAP = new MapSync();
    private static final Path SHARED = FabricLoader.getInstance().getGameDir().resolve("onfocus").resolve("shared");
    /** The markers taken out here, on the other PC or on the site: the PC that keeps them (share-mode Serve, or the site alone) has these. */
    static final MarkerDeletions DELETIONS = new MarkerDeletions(SHARED);
    /** The colours markers from the site's map were given there: what the other PC gets, not the one given them here. */
    static final SiteMarkerColors SITE_COLORS = new SiteMarkerColors(SHARED);
    /** Gives the markers and the map to the player's other PC (share-mode Serve), on threads of its own. */
    static final ShareServer SHARE_SERVER = new ShareServer(SHARED, DELETIONS);
    /** Takes them from the other PC (share-mode Take), on a thread of its own. */
    static final ShareClient SHARE_CLIENT = new ShareClient(SHARED);
    /** Takes the map the site's bots draw ({@code bots-map}), on a thread of its own. */
    static final ShareClient BOTS_MAP = ShareClient.forSite(SHARED.resolveSibling("shared-site"));
    /** How often what's shared is looked at again: the markers and the map folder handed over. */
    private static final int SHARE_CHECK_TICKS = 5 * 20;
    private int shareTicks = SHARE_CHECK_TICKS - 20;
    static final ScheduledExecutorService SITE_RETRY = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread thread = new Thread(r, "Area Explorer site retry");
        thread.setDaemon(true);
        return thread;
    });
    static {
        Runtime.getRuntime().addShutdownHook(new Thread(ExplorerSite::sendSiteOnExit, "Area Explorer site on exit"));
    }
    /** What became of the site's commands, by id: told to the site until it confirms, never run twice. */
    static final SiteCommands COMMANDS = new SiteCommands(FabricLoader.getInstance().getGameDir().resolve("onfocus").resolve("site-commands.tsv"));
    /** The site command select() is starting, so it isn't taken for a run that replaces it. */
    String startingSiteCommand;
    int archiveTicks;
    private long lastLiveSiteNanos;
    int siteFindTicks;
    /** How the run ended went to the site's log already (done, gave up...): turning off doesn't add "stopped". */
    boolean stopLogged;
    /** A saved run is being carried on, for the start line of the log. */
    boolean carryingOn;

    static final String BASE_PREFIX = "Base #";
    /** Item entities already marked this run (or seen near a marker of their kind). */
    final Set<UUID> markedItems = new HashSet<>();
    /** Named pets already marked this run (or seen near their marker). */
    final Set<UUID> markedPets = new HashSet<>();
    int petCheckTicks;
    /** Thrown pearls already marked this run (or seen near their marker). */
    final Set<UUID> markedPearls = new HashSet<>();
    /** Where each pearl not marked yet was on the last scan: one still there since is lying still, not flying. */
    final Map<UUID, Vec3d> pearlsSeen = new HashMap<>();

    /**
     * Blocks the player placed during the run - their ender chest, a shulker box to sort loot into:
     * never marked, nor scored for a base, even when the chunk is scanned again later.
     */
    final LongOpenHashSet playerPlaced = new LongOpenHashSet();
    /** Blocks the player broke lately, to when: what drops there is theirs, not loot. */
    private final Long2LongOpenHashMap playerBroken = new Long2LongOpenHashMap();
    /** Items that dropped where the player broke something. */
    final Set<UUID> playerDrops = new HashSet<>();
    /** How long, and how near a block the player broke, a new item on the ground counts as its drop. */
    private static final long PLAYER_DROP_MILLIS = 60_000;
    private static final double PLAYER_DROP_RADIUS = 3;
    /** Where the player died this run: what lies around there was theirs, for the rest of the run. */
    final List<BlockPos> deathSpots = new ArrayList<>();
    /** How far a death's drops scatter and roll. */
    private static final double DEATH_DROP_RADIUS = 8;
    private ClientPlayerEntity deadPlayer;
    /** How near the player an item just thrown has to come in to be taken for one it threw. */
    private static final double TOSS_RADIUS = 4;

    /** Base clues seen while exploring, by chunk: rescanning a chunk replaces its blocks, its entities stay. */
    final Long2ObjectOpenHashMap<BaseClues.Chunk> baseChunks = new Long2ObjectOpenHashMap<>();
    /** Entities already scored; the server keeps an entity's UUID across chunk reloads. */
    final Set<UUID> scoredEntities = new HashSet<>();
    int baseEntityCheckTicks;
    /** The file's bases section so far. */
    final StringBuilder baseLog = new StringBuilder();
    int basesFound;
    /** Chunks around which a base scored, and the tick they first did. */
    final Long2IntOpenHashMap baseCandidates = new Long2IntOpenHashMap();
    record BaseNumberLookup(String site, SiteSync.Scope scope, CompletableFuture<Long> result) {}
    BaseNumberLookup baseNumberLookup;
    long retryBaseNumberAt;

    /**
     * SCAN: reading the map before the sweep. SETTLE: between passes, letting the map catch up and
     * reading it again. CLEANUP: touring the chunks the passes before missed.
     */
    enum Phase { IDLE, SCAN, SWEEP, SETTLE, CLEANUP, SPIRAL }

    Phase phase = Phase.IDLE;
    int phaseTicks;

    // Selected area, and the chunks of it known to be explored: drawn on the map with Xaero, sent by the server without
    Area area;
    RegistryKey<World> areaDimension;
    /** Flying the whole area again (the map's "Rescan"): explored means loaded this run, not drawn on the map. */
    boolean rescan;
    /** The area's ground flown over this run, for the map and the site; null with no area run going. */
    Coverage coverage;
    /** The run's territory, kept as it goes: a new one for each area picked. */
    String territoryId;
    /** Chunks around a find taken as scanned when rebuilding earlier runs from the finds: the player was that near at least. */
    private static final int FIND_SCANNED_REACH = 4;
    long[] restoredCoverage;
    private long lastCoverageChunk = Long.MIN_VALUE;
    private int coverageCheckTicks;
    /** The coverage version last sent to the site, and when: sent on change, and again every so often in case one got lost. */
    int coverageSentVersion = -1;
    private long lastRescannedChunk = Long.MIN_VALUE;
    private int rescanCheckTicks, lastRescanCheckTick;
    final LongSet explored = new LongOpenHashSet();
    /** Reused for every plan: see {@link #planGrid}. */
    ChunkGrid planGrid;
    /** {@link #explored} as a grid over the area, kept up as chunks get explored; null until a plan needs it. */
    ChunkGrid exploredGrid;
    /**
     * The re-plan after a strip, worked out on {@link #PLANNER} so the game doesn't stall at every
     * turn: ordering the strips takes up to 15 ms. Null with none under way.
     */
    private CompletableFuture<PlannedSweep> pendingSweep;
    /** First task in the strip route, including its approach waypoint. */
    private Segment sweepHead;
    CompletableFuture<PlannedCleanup> pendingCleanup;
    List<Segment> cleanupPlan = List.of();
    int cleanupIndex;
    double cleanupTailBlocks;
    record PlannedCleanup(int generation, List<Segment> spots, double tailBlocks, long nanos) {}
    /** Bumped by every plan: a background one finishing after another plan was made is dropped. */
    int planGeneration;

    private record PlannedSweep(int generation, List<Segment> plan, long prepareNanos, long planNanos) {}

    static final ExecutorService PLANNER = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "Area Explorer planner");
        thread.setDaemon(true);
        return thread;
    });
    boolean xaero;
    XaeroMappedChunkScan scan;
    int mapCheckTicks;
    int cleanupPass;
    SectorTraversal sectors;
    boolean sectorBlocked;
    private boolean sectorExitOnly;
    final SectorReach sectorSwath = new SectorReach();
    final SectorEta sectorEta = new SectorEta();
    /** The current sector's own route was flown: its result says whether the swath was right. */
    boolean sectorWorked;
    int sectorTimed = -1, sectorTicks;
    long[] sectorWork;
    private int sectorWorkTick;
    private List<int[]> sectorGaps = List.of();
    long sectorGapsNanos;
    int[] restoredSwath;

    int radius; // server view distance, in chunks
    int reach;  // chunks to each side of a strip that actually get explored
    /** Rescan: a swath width measured in the middle of a strip, taken on once it's flown to the end. */
    final PendingReach pendingReach = new PendingReach();

    final WaypointFollower follower = new WaypointFollower();
    /** Chunks actually loaded within reach along the flight path, pending the map drawing them. */
    DeferredChunks flownOver;
    long lastFlownChunk = Long.MIN_VALUE;
    /** Rescan: chunks the server won't send though we fly right by them, planned around. */
    WithheldChunks withheld;
    /** Contour pattern: blank chunks left when the current loop was planned, for the time estimate and to notice a loop that changed nothing. */
    long contourOpen = -1;
    int idleLoops;

    // The strip being flown. u runs along it, v across; its width is measured on the side facing blank ground.
    boolean onStrip;
    boolean stripAlongX;
    /** Chunks on that side explored before the strip: they say nothing about how wide it draws. */
    final LongOpenHashSet stripPre = new LongOpenHashSet();
    /** Row the player was actually on at each u of the strip: the width is measured from there. */
    final Int2IntOpenHashMap stripPath = new Int2IntOpenHashMap();
    int measureTicks;
    // For the debug log: the strips flown, and how measuring the last one went
    int stripNumber, stripStartTicks;
    /** Chunks around each cleanup spot that passing it loads. */
    int cleanupRadius;

    boolean paused;
    private boolean forcingToggle, suppressToggleMsg;
    private boolean startedKeeper;

    // Spiral: square rings around a centre chunk. The extents are chunk offsets from the centre
    // reached so far on each side; each leg pushes the next side out by one spacing.
    int spiralCX, spiralCZ;
    int spiralMinX, spiralMaxX, spiralMinZ, spiralMaxZ;
    int spiralDir; // 0 east (+X), 1 south (+Z), 2 west, 3 north
    int legCX, legCZ;

    // Time estimate
    double speed; // horizontal blocks per second, smoothed
    double lastX, lastZ;
    double flightDistance;
    int activeTicks;
    final ProgressEta coverageEta = new ProgressEta();
    /** What the HUD, the site and the chat show: the raw estimate, steadied. */
    final SteadyEta shownEta = new SteadyEta();
    int nextProgressReport;

    public AreaExplorer() {
        super(OnFocusAddon.TRAVEL, "area-explorer", "Automatically takes off and flies over an area picked on Xaero's World Map (right click > Explore) until every chunk in it is loaded.");
        // Stays on through a disconnect so it can reconnect and carry on: Meteor turns other modules off on leaving
        runInMainMenu = true;
        MeteorClient.EVENT_BUS.subscribe(new OffBindListener());
        MeteorClient.EVENT_BUS.subscribe(new ShareListener());
    }

    /** On or off, in a world or the main menu: sharing with the other PC goes on. */
    private class ShareListener {
        @EventHandler
        private void onTick(TickEvent.Post event) {
            siteWork.tickNearFavorites();
            // Off a server, every tick: joining one has to stop the merging into its map before Xaero opens it
            if (++shareTicks < SHARE_CHECK_TICKS && mc.world != null) return;
            shareTicks = 0;
            shareWork.tickMarkerDeletions();
            shareWork.tickShare();
            siteWork.tickFavorites();
        }
    }

    /** How often the mod checks in with the site for commands while it's off. */
    private static final int OFF_CHECK_IN_TICKS = 3 * 20;
    int offCheckInTicks;

    /** Meteor only runs the pause keybind's action while the module is on: this one carries on with a saved run when it's off. */
    private class OffBindListener {
        /** Off, on a server, with site commands on: an idle status every few seconds, so an area sent from the site reaches us. */
        @EventHandler
        private void onTick(TickEvent.Post event) {
            if (isActive()) return;
            if (siteWork.joinCommand != null) {
                siteWork.tickJoinCommand();
                return;
            }
            if (mc.world == null) {
                if (++offCheckInTicks >= OFF_CHECK_IN_TICKS) siteWork.checkInFromMenu();
                return;
            }
            if (mc.player == null || mc.getCurrentServerEntry() == null) return;
            String site = siteWork.siteTarget();
            if (site == null) return;
            siteWork.catchUpSite(site);
            if ((!siteCommands.get() && !COMMANDS.hasPending(site)) || ++offCheckInTicks < OFF_CHECK_IN_TICKS) return;
            offCheckInTicks = 0;
            siteWork.syncLiveSite();
        }

        @EventHandler
        private void onKey(KeyEvent event) {
            if (event.action != KeyAction.Release || isActive() || mc.world == null || mc.currentScreen != null) return;
            if (!pauseKey.get().matches(true, event.key, event.modifiers) || !sessionWork.hasSession()) return;
            // The same key as the module's bind: Meteor turns it on already
            if (keybind.matches(true, event.key, event.modifiers)) return;
            toggle();
            sendToggledMsg();
        }
    }

    @Override
    public WWidget getWidget(GuiTheme theme) {
        WVerticalList list = theme.verticalList();
        WButton forget = list.add(theme.button("Forget saved run")).widget();
        forget.action = () -> {
            if (isActive()) {
                warning("Turn the module off first - it saves the run again when turned off.");
                return;
            }
            if (!sessionWork.hasSession()) {
                info("No saved run for this server.");
                return;
            }
            sessionWork.forgetSession();
            area = null;
            rescan = false;
            info("Saved run forgotten - it starts afresh next time.");
        };

        list.add(theme.horizontalSeparator("Scanned territories")).expandX();
        WTable table = list.add(theme.table()).expandX().widget();
        fillTerritories(theme, table);
        WButton rebuild = list.add(theme.button("Rebuild earlier runs from the finds file (this dimension)")).expandX().widget();
        rebuild.action = () -> {
            if (!rebuildFindsTerritory(() -> fillTerritories(theme, table))) warning("Join the server and turn on all-finds-file first.");
        };
        return list;
    }

    /** A row per territory of this server: shown on the map or not, what and where, and a button to delete it. */
    private void fillTerritories(GuiTheme theme, WTable table) {
        table.clear();
        Territories territories = territories();
        if (territories == null) {
            table.add(theme.label("Join a server to see its territories."));
            return;
        }
        List<Territory> all = territories.all();
        if (all.isEmpty()) {
            table.add(theme.label("None yet - every Area run is kept here."));
            return;
        }
        for (Territory t : all) {
            WCheckbox shown = table.add(theme.checkbox(t.visible)).widget();
            shown.action = () -> territories.setVisible(t, shown.checked);
            table.add(theme.label(t.title())).expandCellX();
            table.add(theme.label(FindsArchive.prettyName(t.dimension) + " · " + t.where()));
            WMinus delete = table.add(theme.minus()).widget();
            delete.action = () -> {
                territories.delete(t);
                fillTerritories(theme, table);
            };
            table.row();
        }
    }

    /** This server's territories, or null off any server. */
    private Territories territories() {
        String key = sessionWork.sessionKey();
        if (key == null) return null;
        Path dir = FabricLoader.getInstance().getGameDir().resolve("onfocus").resolve("area-explorer").resolve("territories").resolve(fileSafe(key));
        return Territories.of(dir, problem -> FILE_LOG.warn(problem));
    }

    /** The run's ground so far, as its territory: on every save of the run and when it's done. */
    void saveRunTerritory() {
        if (coverage == null || area == null || territoryId == null) return;
        Territories territories = territories();
        RegistryKey<World> dimension = areaDimension != null ? areaDimension : mc.world != null ? mc.world.getRegistryKey() : leftDimension;
        if (territories == null || dimension == null) return;
        territories.put(territoryId, fileSafe(dimension.getValue().getPath()), rescan ? Territories.Kind.RESCAN : Territories.Kind.RUN, area, coverage);
    }

    /**
     * Earlier runs, from before territories were kept, rebuilt from the all-finds file of this
     * dimension: the chunks around every find were loaded, so scanned. Rough - ground with nothing on
     * it leaves no trace - but it shows where the runs went. Read on the files thread; false without
     * the file.
     */
    private boolean rebuildFindsTerritory(Runnable done) {
        if (mc.world == null) return false;
        String dimension = fileSafe(mc.world.getRegistryKey().getValue().getPath());
        return siteWork.withArchive(archive -> {
            List<FindsArchive.Find> finds = archive.all();
            if (finds.isEmpty()) {
                mc.execute(() -> info("No finds in this dimension to rebuild from."));
                return;
            }
            int minX = Integer.MAX_VALUE, minZ = Integer.MAX_VALUE, maxX = Integer.MIN_VALUE, maxZ = Integer.MIN_VALUE;
            for (FindsArchive.Find f : finds) {
                minX = Math.min(minX, f.x() >> 4);
                minZ = Math.min(minZ, f.z() >> 4);
                maxX = Math.max(maxX, f.x() >> 4);
                maxZ = Math.max(maxZ, f.z() >> 4);
            }
            Area bounds = new Area(minX - FIND_SCANNED_REACH, minZ - FIND_SCANNED_REACH, maxX + FIND_SCANNED_REACH, maxZ + FIND_SCANNED_REACH);
            Coverage grid = new Coverage(bounds);
            for (FindsArchive.Find f : finds) {
                grid.markChunk(f.x() >> 4, f.z() >> 4);
                grid.markAround(f.x() >> 4, f.z() >> 4, FIND_SCANNED_REACH, (cx, cz) -> true);
            }
            mc.execute(() -> {
                Territories territories = territories();
                if (territories == null) return;
                territories.put("finds-" + dimension, dimension, Territories.Kind.FINDS, bounds, grid);
                info("Rebuilt the earlier runs of %s from (highlight)%d(default) finds: (highlight)%d%%(default) of %dx%d chunks.",
                    FindsArchive.prettyName(dimension), finds.size(), Math.round(grid.coveredShare() * 100), bounds.width(), bounds.depth());
                done.run();
            });
        });
    }

    /** The ticked territories to colour on the World Map while it shows the given dimension; the run going on is coloured as flown instead. */
    public List<Coverage> mapTerritories(RegistryKey<World> dimension) {
        if (!showTerritories.get() || dimension == null) return List.of();
        Territories territories = territories();
        if (territories == null) return List.of();
        String except = mapCoverage(dimension) != null && territoryId != null ? territoryId : "";
        List<Coverage> grids = new ArrayList<>();
        for (Territory t : territories.visible(fileSafe(dimension.getValue().getPath()), except)) grids.add(t.coverage);
        return grids;
    }

    /** What {@link #mapTerritoryRectangles} worked out last, and from which grids at which versions. */
    private List<int[]> territoryRects = List.of();
    private List<Object> territoryRectsKey = List.of();

    /**
     * The ground of the ticked territories as rectangles of chunks that don't overlap: territories
     * scanned over each other show in one even colour, not darker where they meet. Worked out again
     * only when the territories or their ground change.
     */
    public List<int[]> mapTerritoryRectangles(RegistryKey<World> dimension) {
        List<Coverage> grids = mapTerritories(dimension);
        List<Object> key = new ArrayList<>(grids.size() * 2);
        for (Coverage grid : grids) {
            key.add(grid);
            key.add(grid.version());
        }
        if (!key.equals(territoryRectsKey)) {
            List<int[]> rects = new ArrayList<>();
            for (Coverage grid : grids) rects.addAll(grid.rectangles());
            territoryRects = Coverage.union(rects);
            territoryRectsKey = key;
        }
        return territoryRects;
    }

    public SettingColor territoryColor() {
        return territoryColor.get();
    }

    /** Called from the world map's "Explore" option. Starts (or restarts) exploring the given chunk rectangle. */
    public void explore(int x1, int z1, int x2, int z2, RegistryKey<World> dimension) {
        select(x1, z1, x2, z2, dimension, false);
    }

    /** Called from the world map's "Rescan" option: flies the whole rectangle again, mapped or not. */
    public void rescan(int x1, int z1, int x2, int z2, RegistryKey<World> dimension) {
        select(x1, z1, x2, z2, dimension, true);
    }

    private void select(int x1, int z1, int x2, int z2, RegistryKey<World> dimension, boolean again) {
        if (mc.world != null && dimension != null && !dimension.equals(mc.world.getRegistryKey())) {
            error("The selection is in (highlight)%s(default), but you are in (highlight)%s(default).", dimension.getValue(), mc.world.getRegistryKey().getValue());
            return;
        }

        // Waiting to be back where we were dropped: a new area starts from here
        if (reconnecting) {
            reconnecting = false;
            reconnectServer = null;
            rescanOnReturn = false;
        }
        // The site command running until now is done with: another area takes its place
        String site = siteWork.siteTarget();
        if (site != null) {
            String running = COMMANDS.current(site);
            if (running != null && !running.equals(startingSiteCommand)) {
                siteWork.reportSiteCommand(SiteCommands.State.STOPPED, "Replaced by another area" + (area != null && phase != Phase.SPIRAL && phase != Phase.IDLE ? " at %d%%".formatted(percent()) : ""), true);
            }
            COMMANDS.setCurrent(startingSiteCommand == null ? null : site, startingSiteCommand);
        }
        rescan = again;
        territoryId = null;
        area = new Area(Math.min(x1, x2), Math.min(z1, z2), Math.max(x1, x2), Math.max(z1, z2));
        areaDimension = dimension;
        sectors = null;
        sectorBlocked = false;
        if (mode.get() == Mode.Spiral) mode.set(Mode.Area);

        // A new area: the saved run is done with
        sessionWork.forgetSession();
        if (isActive()) {
            paused = false;
            start();
        } else {
            freshStart = true;
            toggle();
        }
    }

    /** The area to highlight on the World Map while it shows the given dimension, or null. */
    public Area mapHighlight(RegistryKey<World> dimension) {
        if (!isActive() || !showOnMap.get() || mode.get() == Mode.Spiral || area == null) return null;
        if (areaDimension != null && dimension != null && !areaDimension.equals(dimension)) return null;
        return area;
    }

    public SettingColor mapColor() {
        return mapColor.get();
    }

    /** The running sector grid to draw while the map shows its dimension, or null. */
    public SectorTraversal mapSectors(RegistryKey<World> dimension) {
        return showSectorGrid.get() && mapHighlight(dimension) != null ? sectors : null;
    }

    /**
     * Unconfirmed chunks of deferred and skipped sectors, as row runs {minCX, minCZ, maxCX, maxCZ}:
     * where the server never sent anything. Counted again every two seconds at most.
     */
    public List<int[]> mapSectorGaps() {
        if (sectors == null) return List.of();
        long now = System.nanoTime();
        if (sectorGapsNanos != 0 && now - sectorGapsNanos < 2_000_000_000L) return sectorGaps;
        sectorGapsNanos = now;
        List<int[]> gaps = new ArrayList<>();
        for (int i = 0, shown = 0; i < sectors.total() && shown < 64; i++) {
            SectorTraversal.State state = sectors.state(i);
            if (state != SectorTraversal.State.DEFERRED && state != SectorTraversal.State.SKIPPED) continue;
            shown++;
            Area sector = sectors.sector(i);
            for (int z = sector.minCZ(); z <= sector.maxCZ(); z++) {
                int start = Integer.MIN_VALUE;
                for (int x = sector.minCX(); x <= sector.maxCX() + 1; x++) {
                    boolean gap = x <= sector.maxCX() && !confirmedChunk(x, z);
                    if (gap && start == Integer.MIN_VALUE) start = x;
                    if (!gap && start != Integer.MIN_VALUE) {
                        gaps.add(new int[]{start, z, x - 1, z});
                        start = Integer.MIN_VALUE;
                    }
                }
            }
        }
        sectorGaps = gaps;
        return gaps;
    }

    /** The World Map commands for the sector under a right click at block (x, z), none outside the running grid. */
    public List<SectorAction> sectorActions(int blockX, int blockZ, RegistryKey<World> dimension) {
        if (sectors == null || mapHighlight(dimension) == null) return List.of();
        int index = sectors.indexOf(blockX >> 4, blockZ >> 4);
        if (index < 0) return List.of();
        List<SectorAction> actions = new ArrayList<>();
        SectorTraversal.State state = sectors.state(index);
        boolean current = index == sectors.currentIndex();
        if (!current && index != sectors.priority() && (state != SectorTraversal.State.COMPLETED || rescan)) actions.add(SectorAction.Next);
        if (state != SectorTraversal.State.SKIPPED && state != SectorTraversal.State.COMPLETED) actions.add(SectorAction.Skip);
        if (rescan && (state == SectorTraversal.State.COMPLETED || current)) actions.add(SectorAction.Rescan);
        return actions;
    }

    public void sectorAction(int blockX, int blockZ, SectorAction action) {
        if (sectors == null || area == null) return;
        int index = sectors.indexOf(blockX >> 4, blockZ >> 4);
        if (index < 0) return;
        Area sector = sectors.sector(index);
        String where = "X %d..%d, Z %d..%d".formatted(sector.minCX() * 16, sector.maxCX() * 16 + 15, sector.minCZ() * 16, sector.maxCZ() * 16 + 15);
        boolean current = index == sectors.currentIndex();
        switch (action) {
            case Next -> {
                sectors.prioritise(index);
                info("Sector at (highlight)%s(default) comes next, after the current one.", where);
            }
            case Skip -> {
                current = sectors.skip(index, this::confirmedChunk, playerChunkX(), playerChunkZ());
                info("Sector at (highlight)%s(default) skipped for this run.", where);
                if (current) {
                    sectorBlocked = false;
                    sectorTimed = -1;
                    if (sectors.current() == null) {
                        finish();
                        return;
                    }
                    sectorTour.enteredSector();
                    sectorTour.reportSector();
                }
            }
            case Rescan -> {
                for (int x = sector.minCX(); x <= sector.maxCX(); x++) {
                    for (int z = sector.minCZ(); z <= sector.maxCZ(); z++) explored.remove(ChunkPos.toLong(x, z));
                }
                exploredGrid = null;
                sectors.prioritise(index);
                info("Sector at (highlight)%s(default) is rescanned %s.", where, current ? "now" : "next");
            }
        }
        sectorWork = null;
        sectorGapsNanos = 0;
        // The current route ends at the old next sector's side, or belongs to a sector left behind
        // (planned again on resuming when paused)
        if (phase == Phase.SWEEP || phase == Phase.SETTLE || phase == Phase.CLEANUP) {
            if (scan != null && phase == Phase.SETTLE) scan.cancel();
            if (phase == Phase.SETTLE) scan = null;
            if (pendingCleanup != null) pendingCleanup.cancel(false);
            pendingCleanup = null;
            stripWork.endStrip(false);
            phase = Phase.SWEEP;
            phaseTicks = 0;
            if (!paused) planSweep();
        }
        sessionWork.saveSession();
    }

    /** "Skipped sectors: X a..b, Z c..d (n blank), ..." for the end of a run. */
    private String skippedSectorsText() {
        List<String> listed = new ArrayList<>();
        for (int i = 0; i < sectors.total(); i++) {
            if (sectors.state(i) != SectorTraversal.State.SKIPPED) continue;
            if (listed.size() == 8) {
                listed.add("and %d more".formatted(sectors.skippedCount() - 8));
                break;
            }
            Area sector = sectors.sector(i);
            listed.add("X %d..%d, Z %d..%d (%d blank)".formatted(sector.minCX() * 16, sector.maxCX() * 16 + 15,
                sector.minCZ() * 16, sector.maxCZ() * 16 + 15, sectors.missing(i, this::confirmedChunk)));
        }
        return "Skipped sectors: " + String.join("; ", listed) + ".";
    }

    /** The ground flown over this run to colour on the World Map while it shows the given dimension, or null. */
    public Coverage mapCoverage(RegistryKey<World> dimension) {
        if (!isActive() || !showFlown.get() || coverage == null || phase == Phase.IDLE || phase == Phase.SPIRAL) return null;
        if (areaDimension != null && dimension != null && !areaDimension.equals(dimension)) return null;
        return coverage;
    }

    public SettingColor flownColor() {
        return flownColor.get();
    }

    /** Meteor normally releases hold binds on screen open, even when the server opens the screen. */
    public boolean keepRunningOnScreen(Screen screen) {
        return phase != Phase.IDLE && (reconnecting || screen instanceof DisconnectedScreen
            || screen instanceof ConnectScreen || screen instanceof DownloadingTerrainScreen || screen instanceof ReconfiguringScreen);
    }

    /** The keybind (pressed with no screen open) pauses / resumes; the GUI still turns it off. */
    @Override
    public void toggle() {
        if (!forcingToggle && pauseOnBind.get() && isActive() && phase != Phase.IDLE && mc.currentScreen == null) {
            setPaused(!paused);
            suppressToggleMsg = true;
            return;
        }
        super.toggle();
    }

    @Override
    public void sendToggledMsg() {
        if (suppressToggleMsg) {
            suppressToggleMsg = false;
            return;
        }
        super.sendToggledMsg();
    }

    /** Really turns the module off, bypassing the pause-on-bind behaviour. */
    void turnOff() {
        if (!isActive()) return;
        forcingToggle = true;
        try {
            super.toggle();
        } finally {
            forcingToggle = false;
        }
    }

    private void onPauseKey() {
        if (isActive() && phase != Phase.IDLE) setPaused(!paused);
    }

    void setPaused(boolean pause) {
        if (reconnecting) {
            returnWork.carryOnHere();
            return;
        }
        if (pause == paused) return;
        paused = pause;
        reportWork.diagnostic("pause-change", paused ? "paused" : "resumed");
        reportWork.diagnosticSnapshot(paused ? "pause" : "resume", false);
        if (paused) {
            returnWork.stopExplorerTakeoff();
            if (holdForward.get()) mc.options.forwardKey.setPressed(false);
            if (phase == Phase.SWEEP) stripWork.endStrip(false); // what's flown of it so far counts
            if (phase == Phase.SPIRAL) info("Paused - press the bind again to continue the spiral.");
            else info("Paused at (highlight)%d%%(default) - press the bind again to continue.", percent());
            siteWork.siteEvent("info", "pause", phase == Phase.SPIRAL ? "Paused the spiral" : "Paused at %d%%".formatted(percent()));
            // Quitting the game now leaves it to carry on next time
            sessionWork.saveSession();
        } else {
            if (northExit == null && mc.player.isOnGround()) returnWork.startExplorerFlight();
            lastX = mc.player.getX();
            lastZ = mc.player.getZ();
            if (sectorBlocked) {
                sectorBlocked = false;
                cleanupPass = 0;
                withheld = new WithheldChunks(area);
                flownOver = new DeferredChunks(area);
                phase = Phase.SWEEP;
            }
            // The chunks around came while paused, maybe long ago: they're in reach all the same
            stripWork.seedFreshChunks();
            stripWork.loadedSamples.clear();
            // We may be anywhere now: the sweep is planned again from here, other routes just carry on
            if (phase == Phase.SWEEP) planSweep();
            else follower.restartLeg(mc.player.getX(), mc.player.getZ());
            info("Resuming - %s", estimateWork.timeLeftText());
            siteWork.siteEvent("info", "resume", "Resumed - " + estimateWork.timeLeftText());
        }
    }

    /** The module's own log file, onfocus/logs/area-explorer.log; the game log gets the lines too. */
    public static final ModuleLog FILE_LOG = new ModuleLog("area-explorer", "AreaExplorer");

    static void log(String fmt, Object... args) {
        FILE_LOG.info(fmt.formatted(args));
    }

    Point updateFollower(double arrive) {
        Point reached = follower.update(mc.player.getX(), mc.player.getZ(), arrive);
        if (reached != null && diagnosticLogging.get()) {
            JsonObject data = reportWork.diagnosticEvent("waypoint-reached");
            data.add("reached", ExplorerReports.diagnosticPoint(reached));
            double distance = Math.hypot(reached.x() - mc.player.getX(), reached.z() - mc.player.getZ());
            data.addProperty("distance", distance);
            data.addProperty("tolerance", arrive);
            data.addProperty("reason", distance <= arrive ? "proximity" : "passed-end-plane");
            diagnostics.log(data);
        }
        return reached;
    }

    /** Chat with notify on, the log file either way. */
    void report(String fmt, Object... args) {
        if (notify.get()) info(fmt, args);
        else log(fmt, args);
    }

    /** Routine progress: chat only with chat-progress on Every (see {@link #tickChatSummary} for Summary), the log file either way. */
    void progress(String fmt, Object... args) {
        if (notify.get() && chatProgress.get() == ChatProgress.Every) info(fmt, args);
        else log(fmt, args);
    }

    /** When chat-progress Summary last spoke, or the run started: the next is summary-minutes after. */
    private long lastChatSummary;

    /** chat-progress Summary: every summary-minutes of the run going on, one line for the progress chat isn't told step by step. */
    private void tickChatSummary() {
        if (!notify.get() || chatProgress.get() != ChatProgress.Summary || paused || phase == Phase.SPIRAL || area == null) {
            lastChatSummary = System.currentTimeMillis();
            return;
        }
        long now = System.currentTimeMillis();
        // A run carried on from its save: the first summary-minutes from now, not at once
        if (lastChatSummary == 0) lastChatSummary = now;
        if (now - lastChatSummary < summaryMinutes.get() * 60_000L) return;
        lastChatSummary = now;
        int eta = estimateWork.etaSeconds();
        String where = sectors != null
            ? "Sector (highlight)%d/%d(default), ".formatted(Math.min(sectors.visited() + 1, sectors.total()), sectors.total())
            : "";
        info("%s(highlight)%d%%(default) %s%s. This run: %s.", where, percent(), rescan ? "rescanned" : "explored",
            eta < 0 ? "" : ", about (highlight)%s(default) left".formatted(formatDuration(eta)), findWork.foundSummary());
    }

    // Everything said in chat goes to the log file as well

    @Override
    public void info(String message, Object... args) {
        super.info(message, args);
        FILE_LOG.info(message.formatted(args));
    }

    @Override
    public void warning(String message, Object... args) {
        super.warning(message, args);
        String text = message.formatted(args);
        FILE_LOG.warn(text);
        // Not the site's own problems: they'd go round in circles while it can't be reached
        if (!text.startsWith("Site:")) siteWork.siteEvent("warn", "warning", text);
    }

    @Override
    public void error(String message, Object... args) {
        super.error(message, args);
        String text = message.formatted(args);
        FILE_LOG.warn(text);
        if (!text.startsWith("Site:")) siteWork.siteEvent("error", "error", text);
    }

    @Override
    public List<Check> readiness() {
        ItemStack chest = mc.player.getEquippedStack(EquipmentSlot.CHEST);
        boolean elytra = LivingEntity.canGlideWith(chest, EquipmentSlot.CHEST) || mc.player.getInventory().contains(stack -> LivingEntity.canGlideWith(stack, EquipmentSlot.CHEST));
        List<Check> checks = new ArrayList<>();
        checks.add(Check.need(elytra, "Elytra ready", "No working elytra on or in the inventory"));
        if (isActive()) return checks;
        if (sessionWork.hasSession()) checks.add(new Check(Level.OK, "A saved run of this server: it goes on from there"));
        else if (mode.get() == Mode.Spiral) checks.add(new Check(Level.OK, "Flies a spiral from where you are"));
        else checks.add(Check.need(area != null, "An area is selected", "No area: select one on Xaero's World Map, right click it and choose Explore"));
        return checks;
    }

    @Override
    public void onActivate() {
        if (mc.player == null || mc.world == null) {
            turnOff();
            return;
        }
        paused = false;
        deadPlayer = mc.player.isDead() ? mc.player : null;
        stopLogged = false;
        StaleRegions.setMaxAgeDays(useXaeroMap.get() ? redrawAfterDays.get() : 0);
        ExplorerSite.stopSiteRetry(); // the run sends every half minute itself
        // Turned on in game while joining for a site command: that run, not the command's
        if (siteWork.joinCommand != null) siteWork.failJoin(siteWork.joinCommand, "A run was started in game instead");
        boolean fresh = freshStart;
        freshStart = false;
        long stepStart = System.nanoTime();
        if (!fresh && sessionWork.resumeSession()) {
            stepStart = slowStep("carrying on with the saved run", stepStart);
            if (!isActive()) return;
        } else if (mode.get() == Mode.Spiral) {
            startSpiral();
        } else if (area == null) {
            error("Select an area on Xaero's World Map, right click it and choose (highlight)Explore(default).");
            turnOff();
            return;
        } else {
            start();
        }
        stepStart = slowStep("starting the run", stepStart);
        if (phase != Phase.IDLE) {
            AutoTotem autoTotem = Modules.get().get(AutoTotem.class);
            if (!autoTotem.isActive()) {
                autoTotem.toggle();
                startedAutoTotem = true;
            }
            markerWork.scanLoadedChunksForMarkers();
            findWork.scanLoadedChunksForSigns();
            stepStart = slowStep("checking the loaded chunks for markers and signs", stepStart);
            // Reads the all-finds file and takes the earlier runs' files in, before any find comes
            siteWork.withArchive(archive -> {});
            markerWork.importMarkerWaypoints();
            stepStart = slowStep("taking earlier markers from Xaero's waypoints", stepStart);
            // Markers from before the groups: into their groups' sets, so the old and the new ones are together
            if (autoMarkers.get() && groupSets.get()) {
                int moved = regroupMarkers();
                if (moved > 0) report("Moved (highlight)%d(default) earlier markers into their groups' waypoint sets.", moved);
            }
            slowStep("regrouping markers", stepStart);
        }
    }

    /** Logs a step of turning on that held the game up noticeably, so a freeze says where it was. Returns now. */
    private static long slowStep(String step, long since) {
        long now = System.nanoTime();
        long ms = (now - since) / 1_000_000;
        if (ms >= 100) FILE_LOG.warn("Turning on: %s took %d ms".formatted(step, ms));
        return now;
    }

    @Override
    public void onDeactivate() {
        reportWork.diagnosticSnapshot("deactivate", true);
        reportWork.diagnostic("deactivate", "module disabled or run finished");
        if (phase != Phase.IDLE && !stopLogged) {
            siteWork.siteEvent("info", "stop", phase == Phase.SPIRAL ? "Stopped the spiral %s out - turning it on carries on".formatted(formatBlocks(spiralExtent() * 16))
                : area == null ? "Stopped" : "Stopped at %d%% - the run is saved, turning it on carries on".formatted(percent()));
            if (phase != Phase.SPIRAL) siteWork.reportSiteCommand(SiteCommands.State.STOPPED, area == null ? "Stopped in game"
                : "Stopped in game at %d%% - turning the module on carries on".formatted(percent()), false);
        }
        stopLogged = true;
        StaleRegions.saveAll();
        // Stopped before done: turning it on again carries on, even after a restart. Done runs forget it right after.
        sessionWork.saveSession();
        if (phase != Phase.IDLE && activeTicks >= MIN_FLIGHT_SECONDS * 20) lastFlightSpeed = flightDistance * 20 / activeTicks;
        if (northExit != null || phase != Phase.IDLE && holdForward.get()) mc.options.forwardKey.setPressed(false);
        northExit = null;
        lastSafetyY = Double.NaN;
        returnWork.stopExplorerTakeoff();
        ElytraControl flight = Modules.get().get(ElytraControl.class);
        if (startedElytraControl) {
            startedElytraControl = false;
            if (flight.isActive()) flight.toggle();
        }
        pendingSafetyLeave = null;
        pendingLeaveFinal = false;
        safetyRetry.reset();
        retryPauseSeconds = 0;
        phase = Phase.IDLE;
        paused = false;
        if (scan != null) scan.cancel();
        scan = null;
        explored.clear();
        exploredGrid = null;
        coverage = null;
        follower.clear();
        stripPre.clear();
        stripPath.clear();
        onStrip = false;
        flownOver = null;
        withheld = null;
        baseChunks.clear();
        baseCandidates.clear();
        baseNumberLookup = null;
        retryBaseNumberAt = 0;
        scoredEntities.clear();
        markedItems.clear();
        markedPets.clear();
        petCheckTicks = 0;
        markedPearls.clear();
        pearlsSeen.clear();
        playerPlaced.clear();
        playerBroken.clear();
        playerDrops.clear();
        deathSpots.clear();
        deadPlayer = null;
        if (mc.world != null) markerWork.markLootPiles(true);
        markerWork.lootPiles.clear();
        baseEntityCheckTicks = 0;
        reconnecting = false;
        lastRunServer = null;
        reconnectServer = null;
        leftDimension = null;
        rescanOnReturn = false;

        // Finds not written yet make the file if there's none: its writes wait for a few to gather
        if (signFile != null || (foundFileDirty && mc.world != null)) {
            findWork.writeFoundFile("─".repeat(58) + "\n  Total: %s · finished %s\n".formatted(findWork.foundSummary(), LocalDateTime.now().format(SIGN_DATE_TIME)));
            report("Saved (highlight)%s(default) to (highlight)%s(default).", findWork.foundSummary(), signFile);
        }
        siteWork.flushArchive();
        // The site hears the run stopped, and gets the finds still waiting - and what it doesn't take, later
        siteWork.syncSite();
        siteWork.finishMap();
        siteWork.retrySite();
        foundFileDirty = false;
        foundFileTicks = 0;
        archiveTicks = 0;
        siteFindTicks = 0;
        pendingSweep = null;
        if (pendingCleanup != null) pendingCleanup.cancel(false);
        pendingCleanup = null;
        cleanupPlan = List.of();
        cleanupIndex = 0;
        cleanupTailBlocks = 0;
        planGeneration++;
        signFile = null;
        fileHeader = null;
        signLog.setLength(0);
        baseLog.setLength(0);
        basesFound = 0;
        foundItems.clear();
        savedSigns.clear();
        savedItems.clear();
        itemCounts.clear();
        fileBaseName = null;
        itemCheckTicks = 0;
        signWriteFailed = false;

        if (startedKeeper) {
            startedKeeper = false;
            ElytraKeeper keeper = Modules.get().get(ElytraKeeper.class);
            if (keeper.isActive()) keeper.toggle();
        }
        if (startedAutoTotem) {
            startedAutoTotem = false;
            AutoTotem autoTotem = Modules.get().get(AutoTotem.class);
            if (autoTotem.isActive()) autoTotem.toggle();
        }
    }

    @Override
    public ModuleStatus status() {
        String text = getInfoString();
        if (text == null) return null;
        boolean counted = phase != Phase.SPIRAL && area != null;
        return new ModuleStatus(text, counted ? percent() / 100.0 : -1, paused ? "press the bind to go on" : null);
    }

    @Override
    public String getInfoString() {
        if (phase == Phase.IDLE) return null;
        if (northExit != null) return "Exiting north";
        if (reconnecting) return "Reconnecting";
        if (phase == Phase.SPIRAL) {
            String info = "Spiral " + formatBlocks(spiralExtent() * 16);
            if (paused) return "Paused " + info;
            int eta = spiralEtaSeconds();
            return eta < 0 ? info : info + " ~" + formatDuration(eta);
        }
        if (area == null) return null;
        String info = infoText();
        if (sectors != null && sectors.current() != null) info = "%s %d/%d%s ".formatted(
            sectors.transit() ? "Transit" : "Sector", Math.min(sectors.visited() + 1, sectors.total()), sectors.total(),
            sectors.deferredCount() > 0 ? " (%d deferred)".formatted(sectors.deferredCount()) : "") + info;
        return rescan ? "Rescan " + info : info;
    }

    private String infoText() {
        if (paused) return "Paused %d%%".formatted(percent());
        if (phase == Phase.SCAN) return "Reading map";
        int eta = estimateWork.etaSeconds();
        if (phase == Phase.SETTLE) return "%d%% checking%s".formatted(percent(),
            sectors != null && eta >= 0 ? " ~" + formatDuration(eta) : "");
        return eta < 0 ? "%d%%".formatted(percent()) : "%d%% ~%s".formatted(percent(), formatDuration(eta));
    }

    /** Explored is what's drawn on Xaero's map: with it installed, and not on a rescan. */
    boolean readsMap() {
        return xaero && !rescan;
    }

    /** A rescan always flies strips: the loops follow the edge of blank map, and there's none. */
    boolean contour() {
        return sectors == null && mode.get() != Mode.Sectors && pattern.get() == Pattern.Contour && !rescan;
    }

    /** Coverage remains global; only route planning and cleanup are confined to the active sector. */
    Area planningArea() {
        return sectors != null && sectors.current() != null ? sectors.current() : area;
    }

    /** Settings can change while an existing run is active; never keep its old global route. */
    private boolean syncAreaMode() {
        if (area == null || phase == Phase.IDLE || phase == Phase.SPIRAL || mode.get() == Mode.Spiral) return false;
        boolean useSectors = mode.get() == Mode.Sectors;
        if (useSectors == (sectors != null)) return false;

        stripWork.endStrip(false);
        planGeneration++;
        if (pendingSweep != null) pendingSweep.cancel(false);
        pendingSweep = null;
        if (pendingCleanup != null) pendingCleanup.cancel(false);
        pendingCleanup = null;
        cleanupPlan = List.of();
        cleanupIndex = 0;
        cleanupTailBlocks = 0;
        cleanupPass = 0;
        sectorBlocked = false;
        follower.clear();
        sweepHead = null;
        shownEta.reset();
        sectors = useSectors ? sectorTour.newSectors() : null;
        if (useSectors) {
            sectorTour.startSectorSwath();
            sectorTour.enteredSector();
        } else if (sectorSwath.auto()) reach = sectorSwath.ceiling() + 1;
        report("Switched the current run to (highlight)%s(default); keeping %d confirmed chunks and rebuilding the route.",
            useSectors ? "Sectors" : "Area", explored.size());

        // Initial reads cover the whole selection and may continue. A settle read belongs to
        // the old planning area, so discard it before constructing the new sweep.
        if (phase != Phase.SCAN) {
            if (phase == Phase.SETTLE && scan != null) {
                scan.cancel();
                scan = null;
            }
            phase = Phase.SWEEP;
            phaseTicks = 0;
            if (sectors != null) sectorTour.reportSector();
            if (!paused) planSweep();
        }
        sessionWork.saveSession();
        return true;
    }

    boolean confirmedChunk(int x, int z) {
        return explored.contains(ChunkPos.toLong(x, z));
    }

    /** Unconfirmed chunks of every sector still to work, re-counted every few seconds for the estimate. */
    long[] sectorWork() {
        if (sectorWork == null || activeTicks - sectorWorkTick >= 100 || activeTicks < sectorWorkTick) {
            sectorWork = sectors.remainingWork(this::confirmedChunk);
            sectorWorkTick = activeTicks;
        }
        return sectorWork;
    }

    int percent() {
        return area == null ? 0 : (int) (explored.size() * 100L / area.total());
    }

    void start() {
        if (areaDimension != null && !areaDimension.equals(mc.world.getRegistryKey())) {
            error("The selected area is in another dimension.");
            turnOff();
            return;
        }

        if (mode.get() == Mode.Sectors) {
            if (sectors == null) sectors = sectorTour.newSectors();
        } else sectors = null;
        resetFlightState();
        cleanupPass = 0;
        sectorBlocked = false;
        onStrip = false;
        explored.clear();
        exploredGrid = null;
        flownOver = new DeferredChunks(area);
        lastFlownChunk = Long.MIN_VALUE;
        contourOpen = -1;
        idleLoops = 0;
        lastRescannedChunk = Long.MIN_VALUE;
        rescanCheckTicks = 0;
        withheld = new WithheldChunks(area);
        lastRescanCheckTick = activeTicks;
        coverage = new Coverage(area);
        if (restoredCoverage != null) coverage.restore(restoredCoverage);
        if (territoryId == null) territoryId = "run-" + System.currentTimeMillis();
        restoredCoverage = null;
        lastCoverageChunk = Long.MIN_VALUE;
        coverageSentVersion = -1;
        stripWork.loadedSamples.clear();
        stripWork.seedFreshChunks();

        if (rescan) {
            markRescanned();
        } else if (!xaero) {
            // Without the map, what the server has sent around us is explored
            ChunkPos p = mc.player.getChunkPos();
            for (int cx = Math.max(area.minCX(), p.x - radius); cx <= Math.min(area.maxCX(), p.x + radius); cx++) {
                for (int cz = Math.max(area.minCZ(), p.z - radius); cz <= Math.min(area.maxCZ(), p.z + radius); cz++) {
                    if (mc.world.getChunkManager().isChunkLoaded(cx, cz)) addExplored(ChunkPos.toLong(cx, cz));
                }
            }
        }
        // A saved run carried on: what it had explored (with the map, reading it again tells that)
        if (restoredExplored != null) {
            // In one go, so the set is sized for them first: added one by one in the order the saved set
            // held them, millions of chunks pile up in a few spots of the growing table, which took minutes
            int before = explored.size();
            explored.addAll(LongArrayList.wrap(restoredExplored));
            diagnosticProgress += explored.size() - before;
            if (exploredGrid != null) exploredGrid.addAll(explored);
            restoredExplored = null;
        }

        String verb = rescan ? (carryingOn ? "Carrying on rescanning" : "Started rescanning") : (carryingOn ? "Carrying on exploring" : "Started exploring");
        siteWork.siteEvent("info", "start", "%s a %dx%d chunk area (X %d to %d, Z %d to %d)".formatted(verb, area.width(), area.depth(),
            area.minCX() * 16, area.maxCX() * 16 + 15, area.minCZ() * 16, area.maxCZ() * 16 + 15));
        siteWork.reportSiteCommand(SiteCommands.State.RUNNING, carryingOn ? "Carrying on" : "", false);

        if (readsMap() && useXaeroMap.get()) {
            phase = Phase.SCAN;
            scan = newScan();
            phaseTicks = 0;
            log("Reading %d World Map regions", scan.pendingRegions());
        } else {
            beginSweep();
        }
    }

    /** State both modes start from: counters, view distance and swath width. */
    void resetFlightState() {
        returnWork.startExplorerFlight();
        diagnosticRun = UUID.randomUUID().toString();
        diagnosticSequence = diagnosticTicks = 0;
        diagnosticChunks = diagnosticProgress = diagnosticLastExplored = 0;
        diagnosticMapRegions = diagnosticMapAdded = 0;
        xaero = FabricLoader.getInstance().isModLoaded("xaeroworldmap");
        if (scan != null) scan.cancel();
        scan = null;
        follower.clear();
        speed = Math.hypot(mc.player.getVelocity().x, mc.player.getVelocity().z) * 20;
        lastX = mc.player.getX();
        lastZ = mc.player.getZ();
        flightDistance = restoredFlightDistance;
        activeTicks = restoredActiveTicks;
        restoredFlightDistance = 0;
        restoredActiveTicks = 0;
        mapCheckTicks = 0;
        stripWork.loadedSamples.clear();
        stripWork.seedFreshChunks();
        stripWork.loadedReachStability.reset();
        coverageEta.reset();
        shownEta.reset();
        sectorEta.reset();
        sectorTimed = -1;
        sectorWorked = false;
        sectorWork = null;
        if (pendingCleanup != null) pendingCleanup.cancel(false);
        pendingCleanup = null;
        cleanupPlan = List.of();
        cleanupIndex = 0;
        cleanupTailBlocks = 0;
        planGeneration++;
        nextProgressReport = 25;
        lastChatSummary = System.currentTimeMillis();

        radius = viewDistance.get() > 0 ? viewDistance.get() : measureRadius();
        // Xaero leaves the outermost loaded ring undrawn; the real value gets measured in flight
        reach = xaero ? Math.max(1, radius - 1) : radius;
        pendingReach.clear();
        Integer learned = learnedReach.get(stripWork.reachKey());
        if (xaero && learned != null && learned != reach) {
            log("Using swath width %d learned in flight instead of %d from the view distance", learned, reach);
            reach = learned;
        }
        if (sectors != null) sectorTour.startSectorSwath();

        if (useElytraKeeper.get()) {
            ElytraKeeper keeper = Modules.get().get(ElytraKeeper.class);
            if (!keeper.isActive()) {
                keeper.toggle();
                startedKeeper = true;
            }
        }
        flightCheckTicks = FLIGHT_CHECK_TICKS;
        if (diagnosticLogging.get()) {
            JsonObject data = reportWork.diagnosticEvent("flight-start");
            data.addProperty("schema", 1);
            data.addProperty("server", mc.getCurrentServerEntry() == null ? "singleplayer" : mc.getCurrentServerEntry().address);
            data.addProperty("viewDistanceSetting", viewDistance.get());
            data.addProperty("clientViewDistance", mc.options.getViewDistance().getValue());
            data.addProperty("overlap", overlap.get());
            data.addProperty("rotationSpeed", rotationSpeed.get());
            data.addProperty("arriveDistanceSetting", arriveDistance.get());
            data.addProperty("cleanupPassLimit", cleanupPasses.get());
            data.addProperty("useXaeroMap", useXaeroMap.get());
            data.addProperty("xaeroInstalled", xaero);
            diagnostics.log(data);
        }
    }

    XaeroMappedChunkScan newScan() {
        Area readArea = phase == Phase.SETTLE ? planningArea() : area;
        return new XaeroMappedChunkScan(readArea.minCX(), readArea.minCZ(), readArea.maxCX(), readArea.maxCZ(), true);
    }

    /** Counts the chunk as explored, in the grid the planners use too. */
    private void addExplored(long key) {
        if (explored.add(key)) {
            diagnosticProgress++;
            if (exploredGrid != null) exploredGrid.add(ChunkPos.getPackedX(key), ChunkPos.getPackedZ(key));
        }
    }

    /** A map region got read (from memory or its file): its drawn chunks are explored. */
    void onRegionRead(long region, LongArrayList mapped) {
        int before = explored.size();
        for (int i = 0; i < mapped.size(); i++) addExplored(mapped.getLong(i));
        diagnosticMapRegions++;
        diagnosticMapAdded += explored.size() - before;
    }

    // Sweep

    private void tickScan() {
        // Xaero indexes its saved region files asynchronously. Waiting here is essential: before
        // the index is ready every distant region looks absent, which used to make a mostly mapped
        // large selection report 0% explored and plan a full-area sweep.
        if (!scan.regionIndexReady()) {
            phaseTicks = 0;
            return;
        }
        ChunkPos p = mc.player.getChunkPos();
        scan.focus(p.x, p.z);
        boolean done = scan.tick(this::onRegionRead);
        // Off as soon as the map around is read: the sweep starts there, and the rest is read in flight
        boolean aroundRead = scan.readAround(clampX(p.x), clampZ(p.z), NEAR_REGIONS);
        if (!done && !aroundRead && ++phaseTicks < SCAN_TIMEOUT_TICKS) return;

        if (done) {
            log("Map read: %s", scan.summary());
            scan = null;
        } else {
            // The sweep is re-planned at every strip (loop) with what's been read by then, and once more when it's all in
            log("Map read around you, %d regions to go, read in flight: %s", scan.pendingRegions(), scan.summary());
        }
        beginSweep();
    }

    /** The chunk column of the area nearest the given one: where the sweep starts from outside it. */
    private int clampX(int chunkX) {
        return MathHelper.clamp(chunkX, area.minCX(), area.maxCX());
    }

    private int clampZ(int chunkZ) {
        return MathHelper.clamp(chunkZ, area.minCZ(), area.maxCZ());
    }

    private void beginSweep() {
        phase = Phase.SWEEP;
        if (sectors != null) {
            if (!sectorTour.prepareSector()) return;
            if (sectorTimed < 0) sectorTour.enteredSector();
            sectorTour.reportSector();
        }
        if (rescan) {
            report("Rescanning (highlight)%dx%d(default) chunks in strips, view distance (highlight)%d(default), strip spacing (highlight)%d(default): items, signs and markers are looked for again and the map is redrawn.",
                area.width(), area.depth(), radius, spacing());
        } else {
            report("Exploring (highlight)%dx%d(default) chunks, view distance (highlight)%d(default), strip spacing (highlight)%d(default). (highlight)%d%%(default) %s.",
                area.width(), area.depth(), radius, spacing(), percent(),
                scan != null ? "explored so far - the rest of the World Map is read in flight, the route and time shrink as it comes in" : "already explored");
        }
        planSweep();
        if (phase == Phase.SWEEP) estimateWork.reportEstimate();
    }

    /** Plans the sweep over blank ground, deferring chunks actually loaded along the flight path. */
    void planSweep() {
        if (!sectorTour.prepareSector()) return;
        if (contour()) {
            planLoop();
            return;
        }
        stripWork.takePendingReach();
        planGeneration++;
        pendingSweep = null;
        long started = System.nanoTime();
        ChunkGrid done = planGrid(true);
        long gridDone = System.nanoTime();
        Area nextSector = sectors != null ? sectors.next(this::confirmedChunk, playerChunkX(), playerChunkZ()) : null;
        sectorExitOnly = sectors != null && sectors.missing(this::confirmedChunk) == 0;
        List<Segment> plan = sectorExitOnly && nextSector != null
            ? List.of(SectorPlanner.exitPoint(planningArea(), reach, nextSector, playerChunkX(), playerChunkZ()))
            : sectors != null ? SectorPlanner.sweep(planningArea(), reach, done, playerChunkX(), playerChunkZ(), nextSector)
            : CoveragePlanner.sweep(area, reach, overlap.get(), done, playerChunkX(), playerChunkZ());
        if (sectors != null && !sectorExitOnly && !plan.isEmpty()) sectorWorked = true;
        if (plan.isEmpty()) {
            cleanupWork.startSettle();
            return;
        }
        long sweepDone = System.nanoTime();
        setRoute(plan);
        long took = System.nanoTime() - started;
        reportWork.notePlan("planning the sweep", took);
        log("Sweep planned: %d strips, %.0f blocks, in %d ms (grid %d, strips %d, route %d)", plan.size(),
            follower.remainingDistance(mc.player.getX(), mc.player.getZ()), took / 1_000_000,
            (gridDone - started) / 1_000_000, (sweepDone - gridDone) / 1_000_000, (System.nanoTime() - sweepDone) / 1_000_000);
    }

    /**
     * {@link #planSweep} with the strips worked out in the background, for the re-plan after each
     * strip. The old route is followed meanwhile: the new one is in a tick or two later.
     */
    private void planSweepInBackground() {
        if (sectors != null) {
            planSweep();
            return;
        }
        if (!sectorTour.prepareSector()) return;
        if (contour()) {
            planLoop();
            return;
        }
        stripWork.takePendingReach();
        long started = System.nanoTime();
        ChunkGrid done = planGrid(true).copy();
        int generation = ++planGeneration;
        Area planArea = planningArea();
        int planReach = reach, planOverlap = overlap.get();
        double fromX = playerChunkX(), fromZ = playerChunkZ();
        long prepareNanos = System.nanoTime() - started;
        pendingSweep = CompletableFuture.supplyAsync(() -> {
            long planStarted = System.nanoTime();
            List<Segment> plan = CoveragePlanner.sweep(planArea, planReach, planOverlap, done, fromX, fromZ);
            return new PlannedSweep(generation, plan, prepareNanos, System.nanoTime() - planStarted);
        }, PLANNER);
    }

    /**
     * Takes the background plan once it's ready. True while one is still being worked out: the old
     * route's ends mean nothing then.
     */
    private boolean awaitPlannedSweep() {
        if (pendingSweep == null) return false;
        if (!pendingSweep.isDone()) return true;
        CompletableFuture<PlannedSweep> future = pendingSweep;
        pendingSweep = null;
        PlannedSweep planned;
        try {
            planned = future.join();
        } catch (CompletionException | CancellationException e) {
            FILE_LOG.error("Planning the sweep in the background failed", e);
            planSweep();
            return false;
        }
        if (planned.generation() != planGeneration) return false;
        if (planned.plan().isEmpty()) {
            cleanupWork.startSettle();
            return false;
        }
        long started = System.nanoTime();
        setRoute(planned.plan());
        long onTick = planned.prepareNanos() + System.nanoTime() - started;
        reportWork.notePlan("planning the sweep", onTick);
        log("Sweep planned: %d strips, %.0f blocks, in %d ms in the background, %d ms on the game thread", planned.plan().size(),
            follower.remainingDistance(mc.player.getX(), mc.player.getZ()), planned.planNanos() / 1_000_000, onTick / 1_000_000);
        return false;
    }

    /**
     * What the planners count as done: explored chunks and optionally chunks loaded along the
     * actual flight path while the map catches up. Rebuilt for every plan from
     * {@link #exploredGrid}: copying its bits is quick, adding a big map's chunks one by one took 10 ms.
     */
    ChunkGrid planGrid(boolean withFlownOver) {
        if (planGrid == null || !planGrid.area().equals(area)) planGrid = new ChunkGrid(area);
        if (exploredGrid == null || !exploredGrid.area().equals(area)) {
            exploredGrid = new ChunkGrid(area);
            exploredGrid.addAll(explored);
        }
        planGrid.setTo(exploredGrid);
        if (withheld != null) planGrid.addAll(withheld.grid());
        if (withFlownOver && flownOver != null) planGrid.addAll(flownOver.grid());
        return planGrid;
    }

    private void tickSweep() {
        if (scan != null) {
            scan.focus(mc.player.getChunkPos().x, mc.player.getChunkPos().z);
            if (++phaseTicks % 200 == 0) log("Reading the World Map in flight: %d regions to go, %d%% explored so far", scan.pendingRegions(), percent());
        }
        if (scan != null && scan.tick(this::onRegionRead)) {
            // The map read at the start has finished: plan again without what turned out drawn
            log("Map read: %s", scan.summary());
            scan = null;
            stripWork.endStrip(false);
            planSweep();
            if (phase == Phase.SWEEP) {
                int eta = estimateWork.etaSeconds();
                report("World Map read in full: (highlight)%d%%(default) explored%s.", percent(),
                    eta < 0 ? "" : ", about (highlight)%s(default) left plus cleanup".formatted(formatDuration(eta)));
            }
            return;
        }
        if (contour()) {
            tickLoop();
            return;
        }
        if (cleanupWork.advanceConfirmedSector()) return;
        if (sectors != null && !sectorExitOnly && sectors.missing(this::confirmedChunk) == 0) {
            stripWork.endStrip(false);
            planSweep();
            return;
        }
        markFlownOver();
        if (awaitPlannedSweep() || phase != Phase.SWEEP) return;

        if (sectors == null && rescan && sweepHead != null && activeTicks % MAP_CHECK_INTERVAL_TICKS == 0
            && !planGrid(false).hasOpenRect(Math.min(sweepHead.x1(), sweepHead.x2()) - reach,
                Math.min(sweepHead.z1(), sweepHead.z2()) - reach,
                Math.max(sweepHead.x1(), sweepHead.x2()) + reach,
                Math.max(sweepHead.z1(), sweepHead.z2()) + reach)) {
            // Approaching a strip or a leftover spot can load all of it before we arrive.
            // Re-plan from here instead of finishing its obsolete transit or sweep leg.
            reportWork.diagnostic("covered-sweep-replan", "first strip task already confirmed covered");
            stripWork.endStrip(false);
            planSweepInBackground();
            return;
        }

        if (onStrip) {
            ChunkPos p = mc.player.getChunkPos();
            stripPath.put(stripAlongX ? p.x : p.z, stripAlongX ? p.z : p.x);
        }

        Point reached = updateFollower(arriveBlocks());
        if (reached != null) {
            if (reached.sweep()) {
                stripWork.endStrip(true);
                // Re-plan after every strip. The just-flown swath is now covered, and starting
                // again from this endpoint keeps the explorer working through nearby blank ground
                // instead of following a stale global route and returning to this pocket later.
                if (sectors == null) {
                    planSweepInBackground();
                    return;
                }
            }
            if (follower.isDone()) {
                cleanupWork.startSettle();
                return;
            }
            if (follower.current().sweep()) stripWork.beginStrip();
        }

        if (sectors != null) return; // fixed two-chunk footprint and a stable route for this sector
        if (onStrip && readsMap() && ++measureTicks >= MEASURE_INTERVAL_TICKS) {
            measureTicks = 0;
            stripWork.measureStrip();
        } else if (onStrip && rescan && ++measureTicks >= ExplorerStrips.LOADED_SAMPLE_TICKS) {
            measureTicks = 0;
            // Just turned onto the strip from one a spacing away: the far rows across it are still coming
            if (activeTicks - stripStartTicks >= ExplorerStrips.LOADED_SETTLE_TICKS) stripWork.sampleLoadedReach();
        }
    }

    // Contour pattern

    /** Plans a nearby contour or narrow corridor centre line. No route left: on to the cleanup. */
    private void planLoop() {
        long started = System.nanoTime();
        ChunkGrid done = planGrid(true);
        long open = ContourPlanner.openCells(area, done);
        // A loop that left as much blank as before won't do better a second time
        if (contourOpen >= 0 && open >= contourOpen && ++idleLoops >= 2) {
            reportWork.diagnostic("contour-stop", "two loops without planned coverage progress");
            reportWork.diagnosticSnapshot("contour-stalled", true);
            log("Loops stopped making progress, %d chunks left for the cleanup", open);
            cleanupWork.startSettle();
            return;
        }
        if (open < contourOpen) idleLoops = 0;
        contourOpen = open;

        List<double[]> loop = ContourPlanner.nextLoop(area, reach, overlap.get(), done, playerChunkX(), playerChunkZ());
        if (loop.isEmpty()) {
            reportWork.diagnostic("contour-stop", "planner returned no loop");
            reportWork.diagnosticSnapshot("contour-empty", true);
            cleanupWork.startSettle();
            return;
        }
        List<Point> points = new ArrayList<>(loop.size());
        for (int i = 0; i < loop.size(); i++) points.add(new Point(loop.get(i)[0] * 16 + 8, loop.get(i)[1] * 16 + 8, i > 0));
        follower.setRoute(points, mc.player.getX(), mc.player.getZ());
        boolean corridor = points.size() > 1 && (points.getFirst().x() != points.getLast().x()
            || points.getFirst().z() != points.getLast().z());
        reportWork.diagnosticRoute(points, corridor ? "corridor-centre" : "contour-loop");
        onStrip = false;
        long took = System.nanoTime() - started;
        reportWork.notePlan("planning a loop", took);
        log("%s planned: %d points, %.0f blocks, %d chunks blank, in %d ms", corridor ? "Corridor centre line" : "Loop",
            points.size(), follower.remainingDistance(mc.player.getX(), mc.player.getZ()), open, took / 1_000_000);
    }

    private void tickLoop() {
        if (++measureTicks >= ExplorerStrips.LOADED_SAMPLE_TICKS) {
            measureTicks = 0;
            // Contours have no fixed strip axis; sample across the actual flight direction.
            var velocity = mc.player.getVelocity();
            stripWork.sampleLoadedReach(Math.abs(velocity.x) >= Math.abs(velocity.z));
        }
        markFlownOver();
        updateFollower(contourArriveBlocks());
        if (activeTicks % MAP_CHECK_INTERVAL_TICKS == 0 && !follower.isDone()) {
            ChunkGrid confirmed = planGrid(false);
            long skipStarted = System.nanoTime();
            // Keep an extra chunk of clearance for small flight deviations. Only confirmed map
            // coverage can remove a leg; recently loaded or unknown chunks cannot.
            for (int skipped = 0; skipped < 32 && !follower.isDone()
                && System.nanoTime() - skipStarted < 2_000_000; skipped++) {
                Point target = follower.current();
                if (CoveragePlanner.hasOpenAlong(area, reach + 1, confirmed, playerChunkX(), playerChunkZ(),
                    (target.x() - 8) / 16, (target.z() - 8) / 16)) break;
                reportWork.diagnostic("covered-leg-skip", "remaining leg swath already confirmed explored");
                follower.skip(mc.player.getX(), mc.player.getZ());
            }
        }
        // Once round, plan the next loop from what is explored now: it lands just inside this one
        if (follower.isDone()) planLoop();
    }

    /** Only loaded chunks along the actual path are deferred while the map catches up. */
    private void markFlownOver() {
        if (!readsMap()) return;
        ChunkPos p = mc.player.getChunkPos();
        if (p.toLong() == lastFlownChunk && activeTicks % MAP_CHECK_INTERVAL_TICKS != 0) return;
        lastFlownChunk = p.toLong();
        if (flownOver == null) flownOver = new DeferredChunks(area);
        var chunks = mc.world.getChunkManager();
        for (int cx = Math.max(area.minCX(), p.x - reach); cx <= Math.min(area.maxCX(), p.x + reach); cx++) {
            for (int cz = Math.max(area.minCZ(), p.z - reach); cz <= Math.min(area.maxCZ(), p.z + reach); cz++) {
                if (chunks.isChunkLoaded(cx, cz)) flownOver.add(cx, cz, activeTicks);
            }
        }
    }

    /** Blocks still to fly in the sweep: the rest of the route, plus for loops a guess at the ones to come. */
    double sweepBlocksLeft() {
        return sweepBlocksLeft(mc.player.getX(), mc.player.getZ());
    }

    /** The same from the given spot - where we were dropped, while off the server. */
    double sweepBlocksLeft(double x, double z) {
        double blocks = follower.remainingDistance(x, z) + (phase == Phase.CLEANUP ? cleanupTailBlocks : 0);
        if (phase == Phase.SWEEP && contour() && area != null) {
            // Use current missing coverage, not the count frozen when the loop was planned.
            blocks = Math.max(blocks, Math.max(0, area.total() - explored.size()) / (double) spacing() * 16);
        }
        return blocks;
    }

    void finish() {
        reportWork.diagnosticSnapshot("finish", true);
        reportWork.diagnostic("finish", explored.size() >= area.total() ? "fully explored" : "cleanup pass limit reached with gaps");
        long missing = area.total() - explored.size();
        String took = formatDuration(activeTicks / 20);
        String text = missing <= 0 ? "Area fully %s in (highlight)%s(default).".formatted(rescan ? "rescanned" : "explored", took)
            : "Done in (highlight)%s(default), (highlight)%d(default) chunks could not be loaded.".formatted(took, missing);
        if (sectors != null && sectors.skippedCount() > 0) text += " " + skippedSectorsText();
        report("%s", text);
        siteWork.siteEvent("success", "finish", text + " Found: " + findWork.foundSummary() + ".");
        siteWork.reportSiteCommand(SiteCommands.State.COMPLETED, text + " Found: " + findWork.foundSummary() + ".", true);
        stopLogged = true;
        saveRunTerritory();
        territoryId = null;
        area = null;
        sectors = null;
        sectorBlocked = false;
        rescan = false;
        turnOff();
        sessionWork.forgetSession();
        returnWork.leaveServer();
    }

    /** A block the player places during a run is theirs (Meteor's place event: by hand or a module of theirs). */
    @EventHandler
    private void onPlaceBlock(PlaceBlockEvent event) {
        if (phase == Phase.IDLE || event.blockPos == null) return;
        playerPlaced.add(event.blockPos.asLong());
    }

    /** What drops where the player breaks a block is theirs for a while. */
    @EventHandler
    private void onBreakBlock(BreakBlockEvent event) {
        if (phase == Phase.IDLE || event.blockPos == null) return;
        long key = event.blockPos.asLong();
        playerPlaced.remove(key);
        playerBroken.put(key, System.currentTimeMillis());
    }

    /**
     * An item coming in thrown (moving) right by the player is one it threw: by hand, or an inventory
     * cleaner of its. Items lying still come in moving not at all, and from far off, as their chunks load.
     */
    @EventHandler
    private void onEntityAdded(EntityAddedEvent event) {
        if (phase == Phase.IDLE || mc.player == null || !(event.entity instanceof ItemEntity item)) return;
        if (item.getVelocity().lengthSquared() > 1e-4 && item.squaredDistanceTo(mc.player) <= TOSS_RADIUS * TOSS_RADIUS) {
            playerDrops.add(item.getUuid());
        }
    }

    /** Called when health changes as well as on ticks, so an automatic respawn can't hide the death. */
    public void observeDeath() {
        if (mc.player != null && mc.player.isDead()) noteDeath(null);
    }

    /** Called as a health packet is applied, before the next flight tick. */
    public void observeDamage(ClientPlayerEntity player, float health) {
        if (phase == Phase.IDLE || player != mc.player || health <= 0 || health >= player.getHealth()) return;
        if (health <= SAFETY_HEALTH) {
            returnWork.queueSafetyLeave("error", "Took damage (%.1f health left)".formatted(health));
            return;
        }
        long now = System.currentTimeMillis();
        if (now - damageReportedAt < DAMAGE_REPORT_INTERVAL_MS) return;
        damageReportedAt = now;
        String text = "Took damage (%.1f -> %.1f health) at X %.1f, Y %.1f, Z %.1f - carrying on, leaving at %.0f or less"
            .formatted(player.getHealth(), health, player.getX(), player.getY(), player.getZ(), SAFETY_HEALTH);
        FILE_LOG.warn(text);
        siteWork.siteEvent("warn", "warning", text);
    }

    /**
     * Logs a death once, with where it happened: paused or rejoining too, since the site's log is the only
     * place to see it from afar. The game makes a new player on respawn, so one player object dies once.
     */
    private void noteDeath(Text cause) {
        if (phase == Phase.IDLE || mc.player == null || mc.world == null || deadPlayer == mc.player) return;
        deadPlayer = mc.player;
        BlockPos pos = mc.player.getBlockPos();
        deathSpots.add(pos); // Keep filtering the player's drops during pauses, too.

        String how = cause == null ? "" : cause.getString().replaceAll("\\s+", " ").strip();
        String message = "Died %s at X %d, Y %d, Z %d%s".formatted(paused ? "while paused" : reconnecting ? "while rejoining" : "while scanning",
            pos.getX(), pos.getY(), pos.getZ(), how.isEmpty() ? "" : " - " + how);
        String line = "%s  %s  %s  %s  %s%n".formatted(Instant.now(), mc.getSession().getUsername(), sessionWork.sessionKey(),
            mc.world.getRegistryKey().getValue(), message);
        Path file = FabricLoader.getInstance().getGameDir().resolve("onfocus").resolve("area-explorer").resolve("scan-deaths.log");
        ExplorerSession.onSessionFiles(() -> {
            try {
                Files.createDirectories(file.getParent());
                Files.writeString(file, line, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
            } catch (IOException e) {
                FILE_LOG.error("Saving the scan death failed", e);
            }
        });
        FILE_LOG.warn(message);
        siteWork.siteEvent("error", "death", message);
        sessionWork.saveSession();
        returnWork.queueSafetyLeave("error", "Player died");
    }

    /** True for an item the player threw, dropped dying, or that dropped where it broke something lately; remembered after. */
    boolean isPlayerDrop(Entity item) {
        if (playerDrops.contains(item.getUuid())) return true;
        for (BlockPos death : deathSpots) {
            if (item.squaredDistanceTo(death.getX() + 0.5, death.getY() + 0.5, death.getZ() + 0.5) <= DEATH_DROP_RADIUS * DEATH_DROP_RADIUS) {
                playerDrops.add(item.getUuid());
                return true;
            }
        }
        if (playerBroken.isEmpty()) return false;
        long now = System.currentTimeMillis();
        playerBroken.values().removeIf(at -> now - at > PLAYER_DROP_MILLIS);
        for (long key : playerBroken.keySet()) {
            BlockPos broken = BlockPos.fromLong(key);
            if (item.squaredDistanceTo(broken.getX() + 0.5, broken.getY() + 0.5, broken.getZ() + 0.5) <= PLAYER_DROP_RADIUS * PLAYER_DROP_RADIUS) {
                playerDrops.add(item.getUuid());
                return true;
            }
        }
        return false;
    }

    /** The player's totem popping: something is attacking. Comes on the network thread. */
    @EventHandler
    private void onPacket(PacketEvent.Receive event) {
        // The death message comes even when the server respawns the player at once and health never reads 0
        if (event.packet instanceof DeathMessageS2CPacket death && phase != Phase.IDLE) {
            mc.execute(() -> {
                if (mc.player != null && death.playerId() == mc.player.getId()) noteDeath(death.message());
            });
            return;
        }
        if (!leaveOnTotemPop.get() || phase == Phase.IDLE) return;
        if (!(event.packet instanceof EntityStatusS2CPacket packet) || packet.getStatus() != EntityStatuses.USE_TOTEM_OF_UNDYING) return;
        if (mc.world == null || mc.player == null || packet.getEntity(mc.world) != mc.player) return;
        ClientPlayerEntity player = mc.player;
        mc.execute(() -> {
            if (player == mc.player) returnWork.queueSafetyLeave("totem", "Totem popped");
        });
    }

    // Shared

    /** Installs direct legs to each task, without intermediate detours around covered ground. */
    void setRoute(List<Segment> plan) {
        sweepHead = phase == Phase.SWEEP && !plan.isEmpty() ? plan.getFirst() : null;
        List<Point> points = new ArrayList<>();
        for (Segment s : plan) {
            if (sectors != null) s = SectorPlanner.project(planningArea(), reach, s);
            points.add(new Point(blockCentre(s.x1()), blockCentre(s.z1()), false));
            if (!s.isSpot()) points.add(new Point(blockCentre(s.x2()), blockCentre(s.z2()), true));
        }
        follower.setRoute(points, mc.player.getX(), mc.player.getZ());
        reportWork.diagnosticRoute(points, "sweep-or-cleanup");
        onStrip = false;
    }

    /**
     * The ground loaded around the player counts as flown over: on entering each chunk, and every
     * second for chunks that came in late. As far as the server sends, not just the planned swath -
     * it often sends a little more, and that ground got seen too. The server unloads what falls out
     * of its range, so only what's around the player now is loaded.
     */
    private void markCoverage() {
        if (coverage == null) return;
        ChunkPos p = mc.player.getChunkPos();
        if (p.toLong() == lastCoverageChunk && ++coverageCheckTicks < 20) return;
        lastCoverageChunk = p.toLong();
        coverageCheckTicks = 0;
        var chunks = mc.world.getChunkManager();
        coverage.markAround(p.x, p.z, MAX_MEASURED_RADIUS, chunks::isChunkLoaded);
    }

    /** Picks up chunks around the player that the map has drawn by now. */
    private void checkMapAroundPlayer() {
        if (!readsMap() || ++mapCheckTicks < MAP_CHECK_INTERVAL_TICKS) return;
        mapCheckTicks = 0;
        if (flownOver != null) {
            int released = flownOver.reconcile(activeTicks, (cx, cz) -> {
                if (explored.contains(ChunkPos.toLong(cx, cz))) return DeferredChunks.State.MAPPED;
                return switch (XaeroMappedChunkScan.mapState(cx, cz)) {
                    case XaeroMappedChunkScan.MAPPED -> DeferredChunks.State.MAPPED;
                    case XaeroMappedChunkScan.NOT_MAPPED -> DeferredChunks.State.BLANK;
                    default -> DeferredChunks.State.UNKNOWN;
                };
            }, this::addExplored);
            if (released > 0) reportWork.diagnostic("deferred-release", "returned " + released + " unconfirmed chunks to planning");
        }
        ChunkPos p = mc.player.getChunkPos();
        int r = radius + MAP_CHECK_EXTRA;
        for (int cx = Math.max(area.minCX(), p.x - r); cx <= Math.min(area.maxCX(), p.x + r); cx++) {
            for (int cz = Math.max(area.minCZ(), p.z - r); cz <= Math.min(area.maxCZ(), p.z + r); cz++) {
                long key = ChunkPos.toLong(cx, cz);
                if (!explored.contains(key) && XaeroMappedChunkScan.mapState(cx, cz) == XaeroMappedChunkScan.MAPPED) addExplored(key);
            }
        }
    }

    /**
     * Rescan: the loaded chunks within the swath width of the player are done - scanned on arrival,
     * and near enough for Xaero to redraw. Checked on entering a chunk, and every so often for ones
     * that came in late. One well inside the swath that the server keeps not sending while its
     * neighbours came is given up on: the sweep used to fly back at it strip after strip, for good.
     */
    private void markRescanned() {
        ChunkPos p = mc.player.getChunkPos();
        if (p.toLong() == lastRescannedChunk && ++rescanCheckTicks < MAP_CHECK_INTERVAL_TICKS) return;
        lastRescannedChunk = p.toLong();
        rescanCheckTicks = 0;
        // Paused or off the server in between doesn't count as waiting for the chunks
        int waited = MathHelper.clamp(activeTicks - lastRescanCheckTick, 0, MAP_CHECK_INTERVAL_TICKS);
        lastRescanCheckTick = activeTicks;
        boolean counting = withheld != null && !paused && (phase == Phase.SWEEP || phase == Phase.CLEANUP || phase == Phase.SETTLE);
        int gaveUp = 0;
        var cm = mc.world.getChunkManager();
        for (int cx = Math.max(area.minCX(), p.x - reach); cx <= Math.min(area.maxCX(), p.x + reach); cx++) {
            for (int cz = Math.max(area.minCZ(), p.z - reach); cz <= Math.min(area.maxCZ(), p.z + reach); cz++) {
                if (cm.isChunkLoaded(cx, cz)) {
                    addExplored(ChunkPos.toLong(cx, cz));
                    if (withheld != null) withheld.loaded(cx, cz);
                    continue;
                }
                // The swath's edge comes in last in flight; and with nothing around loaded either, it's lag
                if (!counting || Math.max(Math.abs(cx - p.x), Math.abs(cz - p.z)) >= reach) continue;
                if (!cm.isChunkLoaded(cx - 1, cz) && !cm.isChunkLoaded(cx + 1, cz)
                    && !cm.isChunkLoaded(cx, cz - 1) && !cm.isChunkLoaded(cx, cz + 1)) continue;
                if (withheld.missed(cx, cz, waited)) gaveUp++;
            }
        }
        if (gaveUp > 0) stripWork.logWithheld(gaveUp, "in %d s in reach while sending the ones around".formatted(WithheldChunks.GIVE_UP_TICKS / 20));
    }

    /** What {@link #lootMarkersFromFile} did: piles marked, piles marked already, items whose kind wasn't known. */
    public record LootImport(int marked, int known, int unknownItems) {}

    /**
     * Loot markers for the items in the all-finds file of this server and dimension, grouped into piles
     * like the ones found in flight. Piles with a loot marker close by already are skipped, so it can
     * be run again. The file is read on the files thread; {@code done} gets the result on the game thread.
     * False if there's no file to read: all-finds-file off, or no world.
     */
    public boolean lootMarkersFromFile(java.util.function.Consumer<LootImport> done) {
        // Names as the file has them: the client's names of the items
        Map<String, Item> byName = new HashMap<>();
        for (Item item : Registries.ITEM) byName.putIfAbsent(ExplorerFinds.itemName(item), item);
        return siteWork.withArchive(archive -> {
            List<FindsArchive.Find> items = archive.finds(FindsArchive.Kind.ITEM);
            mc.execute(() -> {
                if (mc.world == null) return;
                List<ExplorerMarkers.LootPile> piles = new ArrayList<>();
                int unknown = 0;
                for (FindsArchive.Find f : items) {
                    // Older finds may still have the colour codes some packs put in names
                    Item item = byName.get(ExplorerFinds.cleanName(f.name()));
                    if (item == null) {
                        unknown++;
                        continue;
                    }
                    // A box's details are what it holds; ones found before they were kept hold nothing known
                    boolean holds = ItemDetails.holdsItems(item);
                    Map<Item, Integer> inside = new HashMap<>();
                    if (holds) ItemDetails.parseContents(f.details()).forEach((n, c) -> {
                        Item i = byName.get(n);
                        if (i != null) inside.merge(i, c, Integer::sum);
                    });
                    markerWork.addToLoot(piles, item, Math.max(1, f.count()), new BlockPos(f.x(), f.y(), f.z()),
                        holds && f.details().equals(ItemDetails.EMPTY), inside);
                }
                int marked = 0;
                for (ExplorerMarkers.LootPile pile : piles) if (markerWork.placeLootMarker(pile, false)) marked++;
                done.accept(new LootImport(marked, piles.size() - marked, unknown));
            });
        });
    }

    /**
     * Moves the markers made before groups (all in marker-list) to their groups' Xaero sets, in every
     * dimension of this server, coloured as their group. Told by the name: "Base #3", "Loot: ...", a
     * marker's ("End Portal"), a picked item's; anything else in the list was a custom block.
     * Placed shulker boxes' markers from before they were told from loot get their new name too.
     * Returns how many moved or were renamed, -1 if Xaero's Minimap isn't there to move them in.
     */
    public int regroupMarkers() {
        if (!markerWork.toXaero()) return -1;
        String from = markerListName.get().trim().isEmpty() ? "Area Explorer" : markerListName.get().trim();
        // Only in the sets Area Explorer's markers go to: a waypoint of the player's own keeps its name
        int renamed = XaeroWaypoints.rename(Set.of(from, Marker.SHULKER.group), FindsArchive.OLD_PLACED_SHULKER,
            FindsArchive.PLACED_SHULKER, ExplorerMarkers.initials(FindsArchive.PLACED_SHULKER));
        Function<String, String> groups = markerWork.markerGroups();
        int moved = XaeroWaypoints.regroup(from, name -> {
            String group = groups.apply(name);
            return new XaeroWaypoints.Target(group, markerWork.groupColor(group));
        });
        return Math.max(0, renamed) + Math.max(0, moved);
    }

    /** The site address set here, for other modules that talk to the site. */
    public String siteUrlSetting() {
        return siteUrl.get();
    }

    /** The site token set here, for other modules that talk to the site. */
    public String siteTokenSetting() {
        return siteToken.get();
    }

    /** Whether Xaero's map is going to the site: Xaero is then made to save what it draws sooner. */
    public static boolean sendingMap() {
        return MAP.isSending();
    }

    /** Server addresses have ':' in them, which Windows doesn't allow in a file name. */
    static String fileSafe(String name) {
        return name.replaceAll("[^A-Za-z0-9._-]", "_");
    }

    @EventHandler
    private void onChunkData(ChunkDataEvent event) {
        // Possibly a queue or lobby: the chunks around the spot are scanned on getting back there
        if (reconnecting) return;
        stripWork.freshChunks.arrived(event.chunk().getPos().toLong());
        if (phase != Phase.IDLE) diagnosticChunks++;
        long started = System.nanoTime();
        if (phase != Phase.IDLE && autoMarkers.get()) {
            Map<Block, String> wanted = markerWork.markerBlocks();
            if (!wanted.isEmpty() || markerWork.markingBases()) markerWork.scanChunkForMarkers(event.chunk(), wanted);
        }
        if (phase != Phase.IDLE && saveSigns.get()) findWork.scanChunkForSigns(event.chunk());
        long took = System.nanoTime() - started;
        if (took >= ExplorerReports.SLOW_CHUNK_SCAN_NANOS) {
            log("Slow chunk scan: %d ms for chunk %d, %d (markers, bases, signs)", took / 1_000_000, event.chunk().getPos().x, event.chunk().getPos().z);
        }

        // Without the map, a chunk the server sent is explored
        if (xaero || area == null || phase == Phase.IDLE || phase == Phase.SPIRAL) return;
        ChunkPos pos = event.chunk().getPos();
        if (area.contains(pos.x, pos.z)) addExplored(pos.toLong());
    }

    @EventHandler
    private void onGameLeft(GameLeftEvent event) {
        if (phase == Phase.IDLE) return;
        // Dropped in the middle of a flight problem: the same choice as when leaving over it
        if (pendingSafetyLeave != null && pendingLeaveFinal
            || (northExit != null || pendingSafetyLeave != null) && (mc.player == null || returnWork.noRetryReason() != null)) {
            if (!reconnecting) returnWork.rememberRunConnection();
            turnOff();
            return;
        }
        pendingSafetyLeave = null;
        if (reconnecting) {
            returnWork.stopNorthExit();
            rejoinTicks = elsewhereTicks = 0; // dropped again before getting back (a queue?): keep waiting
            rejoinFlightStarted = false;
            returnWork.stopExplorerTakeoff();
            return;
        }
        returnWork.rememberRunConnection();
        siteWork.siteScope(); // remembered for the log while we're off
        returnWork.beginReconnect();
    }

    @EventHandler
    private void onTick(TickEvent.Pre event) {
        long start = System.nanoTime();
        Phase before = phase;
        boolean wasReconnecting = reconnecting, wasPaused = paused;
        boolean watching = phase != Phase.IDLE && !reconnecting && mc.world != null;
        if (watching) reportWork.checkStall(start);
        reportWork.tickWork = null;
        stripWork.freshChunks.tick();
        tickModule();
        if (before != phase || wasReconnecting != reconnecting || wasPaused != paused) {
            reportWork.diagnostic("state-change", "from=" + before + ", reconnecting=" + wasReconnecting + ", paused=" + wasPaused);
        }
        if (phase != Phase.IDLE && start - lastLiveSiteNanos >= 1_000_000_000L) {
            lastLiveSiteNanos = start;
            siteWork.syncLiveSite();
        }

        long took = System.nanoTime() - start;
        if (watching && took >= ExplorerReports.SLOW_TICK_NANOS) {
            log("Slow tick: %d ms in %s%s", took / 1_000_000, phase, reportWork.tickWork != null ? " - " + reportWork.tickWork : "");
        }
        // Loading screens after a rejoin aren't stalls
        reportWork.lastTickEnd = watching && phase != Phase.IDLE && !reconnecting ? System.nanoTime() : 0;
    }

    private void tickModule() {
        if (phase != Phase.IDLE && mc.player != null && mc.world != null) {
            observeDeath();
            if (returnWork.checkFlightSafety()) return;
        }
        // A sector run is one continuous job: short sweeps must not restart the 30 s
        // throughput window every time they settle or clean up. Local reads confirm
        // this run's work; the initial bulk map import remains excluded.
        int etaStage = sectors != null ? Phase.SWEEP.ordinal() : phase.ordinal();
        boolean sectorWork = sectors != null && (phase == Phase.SWEEP || phase == Phase.SETTLE || phase == Phase.CLEANUP)
            && (scan == null || phase == Phase.SETTLE);
        coverageEta.observe(System.nanoTime(), explored.size(), !paused && !reconnecting
            && mc.player != null && mc.world != null
            && (sectorWork || scan == null && (phase == Phase.SWEEP || phase == Phase.CLEANUP)), phase.ordinal(), sectors != null);
        boolean flying = !paused && !reconnecting && mc.player != null && mc.world != null && (scan == null || sectorWork);
        if (sectors != null && flying && sectorTimed >= 0) sectorTicks++;
        shownEta.observe(System.nanoTime(), flying ? estimateWork.etaSeconds(estimateWork.estimateSpeed()) : -1, flying, etaStage);
        if (phase == Phase.IDLE) return;
        if (reconnecting) {
            returnWork.tickReconnect();
            return;
        }
        if (mc.player == null || mc.world == null) {
            // A connection can fail during server reconfiguration, after the world is gone.
            // Meteor only posts GameLeftEvent if the world is still present.
            if (mc.currentScreen instanceof DisconnectedScreen && lastRunServer != null) {
                returnWork.beginReconnect();
                if (reconnecting) returnWork.tickReconnect();
            }
            return;
        }
        returnWork.rememberRunConnection();
        if (!paused && mc.player.isGliding()) safetyRetry.flown();

        if (syncAreaMode()) return;
        reportWork.tickStats();
        estimateWork.tickEstimate();
        checkFlying();
        findWork.scanItems();
        findWork.scanPets();
        markerWork.scanBaseEntities();
        markerWork.confirmBaseCandidates();
        findWork.tickFindFiles();
        tickChatSummary();
        // In case the game goes down without turning the module off first; paused too, as the ground
        // flown by hand still counts
        if (++sessionSaveTicks >= SESSION_SAVE_INTERVAL_TICKS) {
            sessionSaveTicks = 0;
            sessionWork.saveSession();
        }
        if (phase == Phase.SPIRAL) {
            if (paused) return;
            tickSpiral();
            if (phase != Phase.IDLE) steer();
            return;
        }

        if (rescan) markRescanned();
        else checkMapAroundPlayer();
        StaleRegions.saveAllIfDue();
        if (diagnosticLogging.get()) {
            diagnosticTicks++;
            if (diagnosticTicks % 20 == 0) reportWork.diagnostic("flight-position", "periodic");
            if (diagnosticTicks % 100 == 0) reportWork.diagnosticSnapshot("flight-sample", false);
            if (diagnosticTicks >= 600) {
                reportWork.diagnosticSnapshot("area-sample", true);
                diagnosticTicks = 0;
            }
        }
        if (explored.size() >= area.total()) {
            finish();
            return;
        }
        if (phase == Phase.SCAN) {
            tickScan();
            return;
        }
        // Paused and flying by hand, the ground flown is coloured too: it's rescanned (or drawn) as well
        markCoverage();
        if (paused) return;

        switch (phase) {
            case SWEEP -> tickSweep();
            case SETTLE -> cleanupWork.tickSettle();
            case CLEANUP -> cleanupWork.tickCleanup();
            default -> {}
        }
        if (phase != Phase.IDLE && !paused) steer();
    }

    /** A few seconds in: still standing about is worth a word - moving at flying speed isn't, gliding flag or not. */
    private void checkFlying() {
        if (flightCheckTicks <= 0 || paused || phase == Phase.SCAN) return;
        if (--flightCheckTicks > 0) return;
        if (!mc.player.isGliding() && speed < MIN_KNOWN_SPEED) warning("You're not flying - take off and start your elytra fly module.");
    }

    private void steer() {
        follower.steer(mc.player, rotationSpeed.get().floatValue());
        if (lockPitch.get()) mc.player.setPitch(pitch.get().floatValue());
        if (holdForward.get()) mc.options.forwardKey.setPressed(true);
    }

    /** Applied after flight modules choose movement; turns and settling cannot cross a sector edge. */
    @EventHandler(priority = -10000)
    private void onSectorMove(PlayerMoveEvent event) {
        if (northExit != null || pendingSafetyLeave != null
            || sectors == null || sectors.current() == null || paused || reconnecting || mc.player == null
            || phase == Phase.IDLE || phase == Phase.SCAN || phase == Phase.SPIRAL) return;
        Area sector = sectors.current();
        // Leave room for the player's bounding box, not just its centre.
        double margin = mc.player.getWidth() / 2.0 + 0.05;
        double x = SectorPlanner.boundMovement(mc.player.getX(), event.movement.x,
            sector.minCX() * 16.0 + margin, (sector.maxCX() + 1) * 16.0 - margin);
        double z = SectorPlanner.boundMovement(mc.player.getZ(), event.movement.z,
            sector.minCZ() * 16.0 + margin, (sector.maxCZ() + 1) * 16.0 - margin);
        if (x == event.movement.x && z == event.movement.z) return;
        if (diagnosticLogging.get() && activeTicks % 20 == 0)
            reportWork.diagnostic("sector-boundary-clamp", "limited horizontal movement at the current sector boundary");
        ((IVec3d) event.movement).meteor$set(x, event.movement.y, z);
        var velocity = mc.player.getVelocity();
        mc.player.setVelocity(x, velocity.y, z);
    }

    /** Check the movement actually chosen by the flight controller, after sector clamping. */
    @EventHandler(priority = -10001)
    private void onSafetyMove(PlayerMoveEvent event) {
        if (phase == Phase.IDLE || mc.player == null || mc.world == null || mc.player.isDead()
            || mc.player.getAbilities().invulnerable) return;
        if (pendingSafetyLeave == null) {
            Vec3d movement = event.movement;
            boolean fastFlight = !mc.player.isOnGround() && movement.horizontalLengthSquared() >= 0.36;
            boolean hardFall = !mc.player.isOnGround() && mc.player.fallDistance >= 4 && movement.y <= -0.5;
            boolean guidedFlight = (northExit != null || !paused && !Double.isNaN(takeoffPeakY))
                && movement.lengthSquared() >= 0.04;
            if (!(fastFlight || hardFall || guidedFlight) || !obstacleAhead(movement)) return;
            returnWork.queueSafetyRetry("error", "Terrain is in the flight path");
        }
        if (event.movement.lengthSquared() > 0) ((IVec3d) event.movement).meteor$set(0, 0, 0);
    }

    private boolean obstacleAhead(Vec3d movement) {
        var box = mc.player.getBoundingBox();
        Vec3d lookAhead = movement.multiply(2);
        if (!mc.world.getBlockCollisions(mc.player, box.stretch(lookAhead)).iterator().hasNext()) return false;
        int samples = MathHelper.ceil(lookAhead.length() / 0.5);
        for (int step = 1; step <= samples; step++) {
            if (mc.world.getBlockCollisions(mc.player, box.offset(lookAhead.multiply((double) step / samples)))
                .iterator().hasNext()) return true;
        }
        return false;
    }

    /** Largest square ring of loaded chunks around the player, i.e. the effective server view distance. */
    int measureRadius() {
        ChunkPos p = mc.player.getChunkPos();
        var cm = mc.world.getChunkManager();
        int r = 0;
        while (r < MAX_MEASURED_RADIUS) {
            int n = r + 1;
            if (!cm.isChunkLoaded(p.x + n, p.z) || !cm.isChunkLoaded(p.x - n, p.z)
                || !cm.isChunkLoaded(p.x, p.z + n) || !cm.isChunkLoaded(p.x, p.z - n)) break;
            r = n;
        }
        return Math.max(1, r);
    }

    int spacing() {
        if (sectors != null) return SectorPlanner.spacing(reach);
        return CoveragePlanner.spacing(reach, overlap.get());
    }

    /** Distance at which a point counts as reached: faster flight turns wider, so it turns earlier. */
    double arriveBlocks() {
        if (sectors != null) return SectorPlanner.ARRIVAL_BLOCKS;
        return Math.max(arriveDistance.get(), speed * TURN_LEAD_SECONDS);
    }

    /** Keep contour turns inside the measured swath even at high speed. */
    double contourArriveBlocks() {
        return WaypointFollower.contourArrivalDistance(arriveBlocks(), speed, rotationSpeed.get(), reach);
    }

    /** Cleanup must pass close enough to load its target even when turn lead grows at speed. */
    double cleanupArriveBlocks() {
        return Math.min(arriveBlocks(), Math.max(4, reach * 8.0));
    }

    double playerChunkX() {
        return (mc.player.getX() - 8) / 16;
    }

    double playerChunkZ() {
        return (mc.player.getZ() - 8) / 16;
    }

    static double blockCentre(int chunk) {
        return (chunk << 4) + 8;
    }

    static int chunk(double block) {
        return MathHelper.floor(block) >> 4;
    }

    // Spiral

    private void startSpiral() {
        rescan = false;
        sectors = null;
        sectorBlocked = false;
        resetFlightState();
        phase = Phase.SPIRAL;
        spiralCX = legCX = mc.player.getChunkPos().x;
        spiralCZ = legCZ = mc.player.getChunkPos().z;
        spiralMinX = spiralMaxX = spiralMinZ = spiralMaxZ = 0;
        spiralDir = 0;

        report("Spiralling out from (highlight)%d, %d(default), ring spacing (highlight)%d(default) chunks%s.",
            spiralCX << 4, spiralCZ << 4, spacing(),
            spiralMaxRadius.get() > 0 ? ", up to (highlight)%s(default)".formatted(formatBlocks(spiralMaxRadius.get())) : "");
        int eta = spiralEtaSeconds();
        if (eta >= 0) report("Estimated time: (highlight)~%s(default).", formatDuration(eta));
        siteWork.siteEvent("info", "start", "Started a spiral from %d, %d%s".formatted(spiralCX << 4, spiralCZ << 4,
            spiralMaxRadius.get() > 0 ? ", up to " + formatBlocks(spiralMaxRadius.get()) : ""));

        nextSpiralLeg();
    }

    /** Pushes the side the spiral is heading to out by one spacing and flies to that corner. */
    private void nextSpiralLeg() {
        int step = spacing();
        int maxChunks = spiralMaxRadius.get() > 0 ? Math.max(1, spiralMaxRadius.get() >> 4) : Integer.MAX_VALUE;
        if (spiralExtent() + step > maxChunks) {
            report("Spiral reached (highlight)%s(default) in (highlight)%s(default).", formatBlocks(spiralMaxRadius.get()), formatDuration(activeTicks / 20));
            siteWork.siteEvent("success", "finish", "Spiral reached %s in %s. Found: %s.".formatted(formatBlocks(spiralMaxRadius.get()), formatDuration(activeTicks / 20), findWork.foundSummary()));
            stopLogged = true;
            turnOff();
            sessionWork.forgetSession();
            returnWork.leaveServer();
            return;
        }

        switch (spiralDir) {
            case 0 -> legCX = spiralCX + (spiralMaxX += step);
            case 1 -> legCZ = spiralCZ + (spiralMaxZ += step);
            case 2 -> legCX = spiralCX + (spiralMinX -= step);
            default -> legCZ = spiralCZ + (spiralMinZ -= step);
        }
        follower.setRoute(List.of(new Point(blockCentre(legCX), blockCentre(legCZ), true)), mc.player.getX(), mc.player.getZ());
    }

    private void tickSpiral() {
        if (updateFollower(arriveBlocks()) == null) return;
        if (viewDistance.get() == 0) radius = Math.max(radius, measureRadius());
        if (!xaero) reach = radius;
        spiralDir = (spiralDir + 1) & 3;
        nextSpiralLeg();
    }

    /** How far the spiral has got from its centre so far, in chunks. */
    int spiralExtent() {
        return Math.max(Math.max(spiralMaxX, -spiralMinX), Math.max(spiralMaxZ, -spiralMinZ));
    }

    /** Seconds until the spiral reaches its max radius, or -1 without one (or without a speed yet). */
    int spiralEtaSeconds() {
        return spiralEtaSeconds(estimateWork.expectedSpeed());
    }

    int spiralEtaSeconds(double speed) {
        if (spiralMaxRadius.get() <= 0) return -1;
        if (speed < MIN_KNOWN_SPEED) return -1;

        double side = 2.0 * (spiralMaxRadius.get() >> 4), done = 2.0 * spiralExtent();
        double left = Math.max(0, side * side - done * done); // chunks still to cover
        return (int) Math.ceil(left / (spacing() * speed / 16));
    }

    static String formatBlocks(int blocks) {
        return blocks >= 10_000 ? "%.1fk".formatted(blocks / 1000.0) : blocks + "m";
    }

    static String formatDuration(int seconds) {
        if (seconds >= 3600) return "%dh %02dm".formatted(seconds / 3600, seconds % 3600 / 60);
        if (seconds >= 60) return "%dm %02ds".formatted(seconds / 60, seconds % 60);
        return "%ds".formatted(seconds);
    }

    @Override
    public NbtCompound toTag() {
        NbtCompound tag = super.toTag();
        if (tag == null) return null;

        NbtCompound reaches = new NbtCompound();
        learnedReach.forEach(reaches::putInt);
        tag.put("learned-reach", reaches);
        tag.putDouble("last-flight-speed", lastFlightSpeed);
        return tag;
    }

    @Override
    public AreaExplorer fromTag(NbtCompound tag) {
        learnedReach.clear();
        NbtCompound reaches = tag.getCompound("learned-reach");
        for (String key : reaches.getKeys()) learnedReach.put(key, reaches.getInt(key));
        lastFlightSpeed = tag.getDouble("last-flight-speed");

        super.fromTag(tag);
        return this;
    }
}
