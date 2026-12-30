package dev.onfocus.addon.modules;

import dev.onfocus.addon.explore.BaseClues;
import dev.onfocus.addon.explore.Banners;
import dev.onfocus.addon.explore.CoveragePlanner.Area;
import dev.onfocus.addon.explore.FindsArchive;
import dev.onfocus.addon.explore.ItemDetails;
import dev.onfocus.addon.explore.MarkerDeletions;
import dev.onfocus.addon.explore.SiteSync;
import dev.onfocus.addon.xaero.XaeroWaypoints;
import it.unimi.dsi.fastutil.longs.LongArrayList;
import it.unimi.dsi.fastutil.longs.LongOpenHashSet;
import meteordevelopment.meteorclient.settings.*;
import meteordevelopment.meteorclient.systems.waypoints.Waypoint;
import meteordevelopment.meteorclient.systems.waypoints.Waypoints;
import meteordevelopment.meteorclient.utils.player.PlayerUtils;
import meteordevelopment.meteorclient.utils.render.color.SettingColor;
import meteordevelopment.meteorclient.utils.world.Dimension;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.block.AbstractBannerBlock;
import net.minecraft.block.Block;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.block.ChestBlock;
import net.minecraft.block.ShulkerBoxBlock;
import net.minecraft.block.entity.BannerBlockEntity;
import net.minecraft.block.enums.ChestType;
import net.minecraft.client.MinecraftClient;
import net.minecraft.entity.Entity;
import net.minecraft.item.Item;
import net.minecraft.item.Items;
import net.minecraft.registry.Registries;
import net.minecraft.registry.RegistryKey;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.ChunkPos;
import net.minecraft.util.math.ChunkSectionPos;
import net.minecraft.world.World;
import net.minecraft.world.chunk.ChunkSection;
import net.minecraft.world.chunk.WorldChunk;

import java.time.Instant;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.function.Function;

/** Area Explorer's waypoints: storages, spawners, portals, bases and piles of loot marked in Xaero's minimap. */
final class ExplorerMarkers {
    private final MinecraftClient mc = MinecraftClient.getInstance();
    private final AreaExplorer explorer;

    ExplorerMarkers(AreaExplorer explorer) {
        this.explorer = explorer;
    }

    boolean warnedNoMinimap;
    /** How often the entities around the player are checked for base clues. */
    static final int BASE_ENTITY_CHECK_INTERVAL_TICKS = 20;
    /** How much further than the base radius a structure (a village) is looked for. */
    static final int STRUCTURE_REACH = 96;
    /** How much further a Trial Chamber's spawners and vaults are looked for: its corridors run a hundred blocks and more from them. */
    static final int TRIAL_CHAMBER_REACH = 160;
    /** How long a place has to keep scoring before it's marked. */
    static final int BASE_CONFIRM_TICKS = 10 * 20;
    int baseTicks;

    // Auto markers

    /** Block -> waypoint name for everything the markers look for right now, or empty with them off. */
    Map<Block, String> markerBlocks() {
        Map<Block, String> wanted = new HashMap<>();
        if (!explorer.autoMarkers.get()) return wanted;
        boolean end = mc.world != null && mc.world.getRegistryKey() == World.END;
        for (Block block : explorer.customMarkerBlocks.get()) wanted.put(block, block.getName().getString());
        for (AreaExplorer.Marker marker : AreaExplorer.Marker.values()) {
            if (!explorer.markerToggles.get(marker).get()) continue;
            for (Block block : Registries.BLOCK) {
                // The End's own exit portal is no stronghold
                if (block == Blocks.END_PORTAL && end) continue;
                if (marker.blocks.test(block)) wanted.put(block, marker.title);
            }
        }
        return wanted;
    }

    /** Chunks already loaded around the player when exploring starts: the event won't come for them. */
    void scanLoadedChunksForMarkers() {
        Map<Block, String> wanted = markerBlocks();
        if (wanted.isEmpty() && !markingBases()) return;
        ChunkPos p = mc.player.getChunkPos();
        int r = explorer.measureRadius() + 1;
        for (int cx = p.x - r; cx <= p.x + r; cx++) {
            for (int cz = p.z - r; cz <= p.z + r; cz++) {
                WorldChunk chunk = mc.world.getChunkManager().getWorldChunk(cx, cz);
                if (chunk != null) scanChunkForMarkers(chunk, wanted);
            }
        }
    }

    boolean markingBases() {
        return explorer.autoMarkers.get() && explorer.markBases.get();
    }

    boolean markingItems() {
        return explorer.autoMarkers.get() && explorer.markItems.get();
    }

    /** A group's waypoint colour. */
    static ColorSetting colorSetting(String name, String group, SettingColor color, IVisible visible) {
        return new ColorSetting.Builder()
            .name(name)
            .description("Waypoint colour of the " + group + " group. Xaero rounds it to the nearest of its 16 colours.")
            .defaultValue(color)
            .visible(visible)
            .build();
    }

    /**
     * Drops a waypoint on the first block of each wanted kind in the chunk, unless one with that name
     * is already close, and records its base clues for the base check.
     */
    void scanChunkForMarkers(WorldChunk chunk, Map<Block, String> wanted) {
        boolean bases = markingBases();
        Map<Block, BaseClues.Clue> clues = bases ? BaseClues.blockClues(mc.world.getRegistryKey()) : Map.of();
        BaseClues.Chunk baseChunk = new BaseClues.Chunk();
        Map<String, BlockPos> found = new HashMap<>();
        String bannerDesign = null;
        ChunkSection[] sections = chunk.getSectionArray();
        int baseX = chunk.getPos().getStartX(), baseZ = chunk.getPos().getStartZ();
        for (int i = 0; i < sections.length; i++) {
            ChunkSection section = sections[i];
            if (section.isEmpty()) continue;
            if (bases && section.hasAny(BaseClues::isTrialChamberSign)) baseChunk.markTrialChamber();
            else if (bases && section.hasAny(BaseClues::isStructureSign)) baseChunk.markStructure();
            // The palette says cheaply whether a section has any of the blocks at all
            if (!section.hasAny(state -> wanted.containsKey(state.getBlock())
                || (bases && (clues.containsKey(state.getBlock()) || state.getBlock() instanceof ChestBlock
                    || state.getBlock() instanceof AbstractBannerBlock
                    || BaseClues.isVillagePath(state) || BaseClues.isChamberCopper(state))))) continue;
            int baseY = ChunkSectionPos.getBlockCoord(chunk.sectionIndexToCoord(i));
            for (int y = 0; y < 16; y++) {
                for (int z = 0; z < 16; z++) {
                    for (int x = 0; x < 16; x++) {
                        // The player's own blocks: their ender chest, their shulker box
                        if (!explorer.playerPlaced.isEmpty() && explorer.playerPlaced.contains(BlockPos.asLong(baseX + x, baseY + y, baseZ + z))) continue;
                        BlockState state = section.getBlockState(x, y, z);
                        String name = wanted.get(state.getBlock());
                        boolean banner = AreaExplorer.Marker.BANNER.title.equals(name);
                        // A banner a structure put up is no find, and gives no base away; a plain one is no find either
                        String design = (banner || bases) && state.getBlock() instanceof AbstractBannerBlock
                            ? playerBannerDesign(chunk, new BlockPos(baseX + x, baseY + y, baseZ + z)) : null;
                        if (banner && (design == null || Banners.plain(design))) name = null;
                        if (name != null && !found.containsKey(name)) {
                            found.put(name, new BlockPos(baseX + x, baseY + y, baseZ + z));
                            if (banner) bannerDesign = design;
                        }
                        if (!bases) continue;
                        if (design != null) {
                            baseChunk.addBlock(BaseClues.Clue.BANNER, baseX + x, baseY + y, baseZ + z);
                            continue;
                        }
                        BaseClues.Clue clue = clues.get(state.getBlock());
                        // One half of each pair, so a double chest counts once; single chests say nothing
                        if (clue == null && state.getBlock() instanceof ChestBlock && state.get(ChestBlock.CHEST_TYPE) == ChestType.LEFT) {
                            clue = BaseClues.Clue.DOUBLE_CHEST;
                        }
                        if (clue != null) baseChunk.addBlock(clue, baseX + x, baseY + y, baseZ + z);
                        else if (BaseClues.isVillagePath(state)) baseChunk.addVillagePath();
                        else if (BaseClues.isChamberCopper(state)) baseChunk.addChamberCopper();
                    }
                }
            }
        }
        String design = bannerDesign;
        found.forEach((name, pos) -> placeMarker(name, pos, AreaExplorer.Marker.BANNER.title.equals(name) && design != null ? design : ""));

        if (!bases) return;
        long key = chunk.getPos().toLong();
        BaseClues.Chunk old = explorer.baseChunks.get(key);
        if (old != null) baseChunk.keepEntitiesOf(old);
        if (baseChunk.isEmpty()) {
            explorer.baseChunks.remove(key);
            return;
        }
        explorer.baseChunks.put(key, baseChunk);
        checkBase(chunk.getPos());
    }

    /** Scores the entities around the player that aren't scored yet. Entities don't come with the chunk, so they're polled. */
    void scanBaseEntities() {
        if (!markingBases() || ++explorer.baseEntityCheckTicks < BASE_ENTITY_CHECK_INTERVAL_TICKS) return;
        explorer.baseEntityCheckTicks = 0;
        RegistryKey<World> dimension = mc.world.getRegistryKey();
        LongOpenHashSet changed = new LongOpenHashSet();
        for (Entity entity : mc.world.getEntities()) {
            BaseClues.Clue clue = BaseClues.entityClue(entity, dimension);
            if (clue == null || !explorer.scoredEntities.add(entity.getUuid())) continue;
            long key = entity.getChunkPos().toLong();
            explorer.baseChunks.computeIfAbsent(key, k -> new BaseClues.Chunk()).addEntity(clue, entity.getBlockPos());
            changed.add(key);
        }
        changed.forEach(key -> checkBase(new ChunkPos(key)));
    }

    /** The known chunks with base clues whose centres are within the given distance of the chunk's (plus half a chunk's diagonal, so chunks partly inside count). */
    List<BaseClues.Chunk> chunksAround(ChunkPos around, int blocks) {
        int chunkR = (blocks + 15) >> 4;
        long reach2 = (long) (blocks + 11) * (blocks + 11);
        List<BaseClues.Chunk> chunks = new ArrayList<>();
        for (int cx = around.x - chunkR; cx <= around.x + chunkR; cx++) {
            for (int cz = around.z - chunkR; cz <= around.z + chunkR; cz++) {
                long dx = (cx - around.x) * 16L, dz = (cz - around.z) * 16L;
                if (dx * dx + dz * dz > reach2) continue;
                BaseClues.Chunk chunk = explorer.baseChunks.get(ChunkPos.toLong(cx, cz));
                if (chunk != null) chunks.add(chunk);
            }
        }
        return chunks;
    }

    /** What's within the base radius of the chunk, scored, with structures looked for further out: a village spreads far past its bell. */
    BaseClues.Score scoreAround(ChunkPos around) {
        BaseClues.Nearby nearby = BaseClues.nearby(chunksAround(around, explorer.baseRadius.get() + STRUCTURE_REACH),
            chunksAround(around, explorer.baseRadius.get() + TRIAL_CHAMBER_REACH));
        return BaseClues.score(chunksAround(around, explorer.baseRadius.get()), nearby);
    }

    /**
     * A place around the chunk that scores enough becomes a candidate: it's marked only if it still
     * does a few seconds later, once the chunks and villagers around have come in - often the ones
     * that show it's a village.
     */
    void checkBase(ChunkPos around) {
        BaseClues.Score score = scoreAround(around);
        if (score.total() < explorer.baseScore.get() || explorer.baseCandidates.containsKey(around.toLong())) return;
        explorer.baseCandidates.put(around.toLong(), baseTicks);
        AreaExplorer.log("Base candidate near %d, %d, score %.0f: %s", score.centre().getX(), score.centre().getZ(), score.total(), score.summary());
    }

    void confirmBaseCandidates() {
        baseTicks++;
        if (explorer.baseCandidates.isEmpty() || baseTicks % 20 != 0) return;
        long siteNumber = highestSiteBaseNumber();
        if (siteNumber < 0) return;
        for (long key : new LongArrayList(explorer.baseCandidates.keySet())) {
            if (baseTicks - explorer.baseCandidates.get(key) < BASE_CONFIRM_TICKS) continue;
            explorer.baseCandidates.remove(key);
            BaseClues.Score score = scoreAround(new ChunkPos(key));
            if (score.total() >= explorer.baseScore.get()) markBase(score, siteNumber);
            else AreaExplorer.log("Base candidate near %d, %d dropped on the recheck, score %.0f now: %s", score.centre().getX(), score.centre().getZ(), score.total(), score.summary());
        }
    }

    /** A negative result leaves the candidates queued until the site's numbering is known. */
    long highestSiteBaseNumber() {
        String site = explorer.siteWork.siteTarget();
        if (site == null || mc.getCurrentServerEntry() == null) return 0;
        SiteSync.Scope scope = explorer.siteWork.archiveSpot().scope();
        if (explorer.baseNumberLookup == null || !site.equals(explorer.baseNumberLookup.site()) || !scope.equals(explorer.baseNumberLookup.scope())) {
            explorer.baseNumberLookup = new AreaExplorer.BaseNumberLookup(site, scope, AreaExplorer.SITE.fetchHighestBaseNumber(site, explorer.siteToken.get().trim(), scope));
            explorer.retryBaseNumberAt = 0;
        }
        CompletableFuture<Long> result = explorer.baseNumberLookup.result();
        if (!result.isDone()) return -1;
        try {
            return result.join();
        } catch (CompletionException e) {
            long now = System.currentTimeMillis();
            if (explorer.retryBaseNumberAt == 0) {
                AreaExplorer.FILE_LOG.warn("Couldn't read the site's highest base number for %s: %s".formatted(scope, e.getCause().getMessage()));
                explorer.warning("Couldn't read the site's highest base number. Update the site or set first-base-number above 1 to continue locally.");
                explorer.retryBaseNumberAt = now + 30_000;
            } else if (now >= explorer.retryBaseNumberAt) {
                explorer.baseNumberLookup = null;
            }
            return explorer.firstBaseNumber.get() > 1 ? 0 : -1;
        }
    }

    /** Marks the base unless it has its marker already. */
    void markBase(BaseClues.Score score, long siteNumber) {
        int r = explorer.baseRadius.get();
        BlockPos centre = score.centre();
        long spacing = Math.max(explorer.markerSpacing.get(), r);
        List<XaeroWaypoints.Spot> existing = existingMarkers();
        long highestNumber = Math.max(siteNumber, explorer.firstBaseNumber.get() - 1L);
        for (XaeroWaypoints.Spot spot : existing) {
            if (!spot.name().startsWith(AreaExplorer.BASE_PREFIX)) continue;
            try {
                long number = Long.parseLong(spot.name().substring(AreaExplorer.BASE_PREFIX.length()).trim());
                if (number < Long.MAX_VALUE) highestNumber = Math.max(highestNumber, number);
            } catch (NumberFormatException ignored) {
            }
            if (near(spot, centre, spacing)) return; // this base already has its marker
        }

        long nextNumber = highestNumber + 1;
        String name = AreaExplorer.BASE_PREFIX + nextNumber;
        if (!addMarker(AreaExplorer.BASES_GROUP, name, "B" + nextNumber, "star", explorer.basesColor.get(), centre)) return;
        int points = (int) Math.round(score.total());
        explorer.report("Marked (highlight)%s(default) at (highlight)%d, %d, %d(default), score (highlight)%d(default): %s.",
            name, centre.getX(), centre.getY(), centre.getZ(), points, score.summary());

        if (!explorer.basesToFile.get()) return;
        explorer.basesFound++;
        explorer.baseLog.append(ExplorerFinds.entryLine(explorer.basesFound, centre, name)).append(AreaExplorer.SIGN_INDENT).append("score ").append(points).append(": ").append(score.summary()).append("\n\n");
        explorer.foundFileDirty = true;
        explorer.siteWork.archiveFind(new FindsArchive.Find(FindsArchive.Kind.BASE, centre.getX(), centre.getY(), centre.getZ(), LocalDateTime.now(),
            name, 0, "", "score " + points + ": " + score.summary()));
    }

    /**
     * "Red Banner: black creeper, white border" for a banner a player made; null for one a structure
     * generates with, or one whose design isn't loaded.
     */
    static String playerBannerDesign(WorldChunk chunk, BlockPos pos) {
        if (!(chunk.getBlockEntity(pos) instanceof BannerBlockEntity banner)) return null;
        String base = banner.getColorForState().asString();
        List<String> layers = new ArrayList<>();
        for (var layer : banner.getPatterns().layers()) {
            String pattern = layer.pattern().getKey().map(key -> key.getValue().getPath()).orElse("pattern");
            layers.add(pattern + ":" + layer.color().asString());
        }
        return Banners.generated(base, layers) ? null : Banners.describe(base, layers);
    }

    void placeMarker(String name, BlockPos pos, String details) {
        for (XaeroWaypoints.Spot spot : existingMarkers()) {
            // One placed before the shulker box's was renamed is the same marker
            String spotName = FindsArchive.markerName(FindsArchive.Kind.MARKER, spot.name());
            if (spotName.equals(name) && near(spot, pos, explorer.markerSpacing.get())) return;
        }

        AreaExplorer.Marker kind = null;
        for (AreaExplorer.Marker marker : AreaExplorer.Marker.values()) {
            if (marker.title.equals(name)) kind = marker;
        }
        boolean added = kind != null ? addMarker(kind.group, name, initials(name), kind.icon, explorer.markerColors.get(kind).get(), pos)
            : addMarker(AreaExplorer.CUSTOM_GROUP, name, initials(name), "star", explorer.customColor.get(), pos);
        if (!added) return;
        explorer.report("Marked (highlight)%s(default) at (highlight)%d, %d, %d(default).", name, pos.getX(), pos.getY(), pos.getZ());
        // Into the all-finds file too, and so to the site
        explorer.siteWork.archiveFind(new FindsArchive.Find(FindsArchive.Kind.MARKER, pos.getX(), pos.getY(), pos.getZ(), LocalDateTime.now(), name, 0, "", details));
    }

    /** Servers whose earlier markers were taken from Xaero's waypoints this session. */
    static final Set<String> MARKERS_IMPORTED = new HashSet<>();

    /**
     * The markers dropped before they went into the all-finds file - End Portals, Shulker Boxes,
     * custom blocks... - taken from Xaero's waypoints of every dimension of this server, once a
     * session; what's in already is skipped. With site-sync they go to the site like any find.
     */
    void importMarkerWaypoints() {
        if (!explorer.allFinds.get() || mc.world == null || !toXaero()) return;
        String server = explorer.siteWork.archiveSpot().server();
        if (!MARKERS_IMPORTED.add(server)) return;
        Set<String> titles = new HashSet<>();
        for (AreaExplorer.Marker marker : AreaExplorer.Marker.values()) titles.add(marker.title);
        titles.add(FindsArchive.OLD_PLACED_SHULKER);
        for (Block block : explorer.customMarkerBlocks.get()) titles.add(block.getName().getString());

        Map<String, List<FindsArchive.Find>> byDimension = new HashMap<>();
        for (XaeroWaypoints.Saved w : XaeroWaypoints.allOnServer()) {
            if (AreaExplorer.SITE_GROUP.equals(w.set())) continue; // made on the site: there already
            if (!titles.contains(w.name()) && !AreaExplorer.CUSTOM_GROUP.equals(w.set())) continue;
            LocalDateTime found = w.createdAt() > 0
                ? LocalDateTime.ofInstant(java.time.Instant.ofEpochMilli(w.createdAt()), java.time.ZoneId.systemDefault())
                : LocalDateTime.now();
            byDimension.computeIfAbsent(w.dimension(), d -> new ArrayList<>())
                .add(new FindsArchive.Find(FindsArchive.Kind.MARKER, w.x(), w.y(), w.z(), found, w.name(), 0, "", ""));
        }
        byDimension.forEach((dimension, finds) -> {
            ExplorerSite.ArchiveSpot spot = explorer.siteWork.archiveSpot(dimension);
            explorer.siteWork.withArchive(spot, archive -> {
                int added = 0;
                for (FindsArchive.Find find : finds) {
                    if (archive.add(find)) added++;
                }
                if (added == 0) return;
                AreaExplorer.FILE_LOG.info("Markers: %d earlier ones of %s taken from Xaero's waypoints".formatted(added, spot.dimension()));
                int count = added;
                mc.execute(() -> explorer.report("Took (highlight)%d(default) earlier markers of %s from Xaero's waypoints into the all-finds file%s.",
                    count, FindsArchive.prettyName(spot.dimension()), spot.site() != null ? " and the site" : ""));
            });
        });
    }

    /**
     * Items lying close together: one marker for the lot, named after what's in it -
     * "Loot: Elytra, Shulker Box ×2 (Totem of Undying ×24, Elytra ×1 +3), Empty Shulker Box".
     */
    static final class LootPile {
        final BlockPos first;
        final Map<LootKind, Integer> counts = new HashMap<>();
        /** What the shulker boxes and bundles in it hold, together. */
        final Map<Item, Integer> inside = new HashMap<>();
        /** Where the best item lies: the marker goes on it. */
        BlockPos best;
        int bestRank = Integer.MAX_VALUE;
        int quietScans;

        LootPile(BlockPos first) {
            this.first = first;
        }
    }

    /** A kind of item in a pile: an empty shulker box is told from one with something in. */
    record LootKind(Item item, boolean empty) {
        String name() {
            return (empty ? "Empty " : "") + ExplorerFinds.itemName(item);
        }
    }

    /** Items closer than this to a pile's first one are part of it. */
    static final int LOOT_RADIUS = 16;
    /** Item scans a pile has to go without a new item before it's marked: the entities around come in over a few seconds. */
    static final int LOOT_SETTLE_SCANS = 5;
    static final String LOOT_PREFIX = "Loot: ";
    /** Kinds named in a pile's marker; the rest are "+N". */
    static final int LOOT_NAMED_KINDS = 3;
    /** Kinds of what's inside named after the shulker boxes holding them; the rest are "+N". */
    static final int LOOT_NAMED_INSIDE = 2;
    final List<LootPile> lootPiles = new ArrayList<>();

    /**
     * Puts an item found on the ground into the pile it lies by, or starts one. {@code empty}: a
     * shulker box with nothing in; {@code inside}: what one holds, by kind.
     */
    void addToLoot(List<LootPile> piles, Item item, int count, BlockPos pos, boolean empty, Map<Item, Integer> inside) {
        // The nearest one: piles a little over LOOT_RADIUS apart both reach items between them
        LootPile pile = null;
        double nearest = (double) LOOT_RADIUS * LOOT_RADIUS;
        for (LootPile p : piles) {
            double d = p.first.getSquaredDistance(pos);
            if (d < nearest) {
                nearest = d;
                pile = p;
            }
        }
        if (pile == null) piles.add(pile = new LootPile(pos));
        LootKind kind = new LootKind(item, empty);
        pile.counts.merge(kind, count, Integer::sum);
        LootPile into = pile;
        inside.forEach((i, n) -> into.inside.merge(i, n, Integer::sum));
        pile.quietScans = 0;
        // A box holding elytra puts the marker on it, as elytra lying there would
        int rank = lootRank(kind);
        for (Item i : inside.keySet()) rank = Math.min(rank, lootRank(i));
        if (rank < pile.bestRank) {
            pile.bestRank = rank;
            pile.best = pos;
        }
    }

    /** Marks the piles nothing has been added to for a while; all of them with {@code all}. */
    void markLootPiles(boolean all) {
        for (Iterator<LootPile> it = lootPiles.iterator(); it.hasNext(); ) {
            LootPile pile = it.next();
            if (!all && ++pile.quietScans < LOOT_SETTLE_SCANS) continue;
            it.remove();
            placeLootMarker(pile, true);
        }
    }

    /** The pile's marker, unless there's one for loot here already; true if it got one. */
    boolean placeLootMarker(LootPile pile, boolean announce) {
        for (XaeroWaypoints.Spot spot : existingMarkers()) {
            if (spot.name().startsWith(LOOT_PREFIX) && near(spot, pile.best, 2L * LOOT_RADIUS)) return false;
        }
        List<Map.Entry<LootKind, Integer>> kinds = new ArrayList<>(pile.counts.entrySet());
        kinds.sort(Comparator.<Map.Entry<LootKind, Integer>>comparingInt(e -> lootRank(e.getKey()))
            .thenComparing(Map.Entry.<LootKind, Integer>comparingByValue().reversed()));
        StringBuilder name = new StringBuilder(LOOT_PREFIX);
        boolean insideNamed = false;
        for (int i = 0; i < kinds.size() && i < LOOT_NAMED_KINDS; i++) {
            LootKind kind = kinds.get(i).getKey();
            if (i > 0) name.append(", ");
            name.append(kind.name());
            if (kinds.get(i).getValue() > 1) name.append(" ×").append(kinds.get(i).getValue());
            // What the boxes hold, after the first of them: "Shulker Box ×2 (Totem of Undying ×24, Elytra ×1 +3)"
            if (!insideNamed && !kind.empty() && !pile.inside.isEmpty() && ItemDetails.holdsItems(kind.item())) {
                insideNamed = true;
                name.append(" (").append(insideSummary(pile.inside)).append(')');
            }
        }
        if (kinds.size() > LOOT_NAMED_KINDS) name.append(" +").append(kinds.size() - LOOT_NAMED_KINDS);

        BlockPos pos = pile.best;
        if (!addMarker(AreaExplorer.ITEMS_GROUP, name.toString(), initials(kinds.getFirst().getKey().name()), "square", explorer.itemsColor.get(), pos)) return false;
        if (announce) explorer.report("Marked (highlight)%s(default) on the ground at (highlight)%d, %d, %d(default).", name, pos.getX(), pos.getY(), pos.getZ());
        return true;
    }

    /** "Totem of Undying ×24, Elytra ×1 +3": the best kinds inside first, by {@link #lootRank(Item)}, then the most. */
    String insideSummary(Map<Item, Integer> inside) {
        List<Map.Entry<Item, Integer>> kinds = new ArrayList<>(inside.entrySet());
        kinds.sort(Comparator.<Map.Entry<Item, Integer>>comparingInt(e -> lootRank(e.getKey()))
            .thenComparing(Map.Entry.<Item, Integer>comparingByValue().reversed()));
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < kinds.size() && i < LOOT_NAMED_INSIDE; i++) {
            if (i > 0) sb.append(", ");
            sb.append(ExplorerFinds.itemName(kinds.get(i).getKey())).append(" ×").append(kinds.get(i).getValue());
        }
        if (kinds.size() > LOOT_NAMED_INSIDE) sb.append(" +").append(kinds.size() - LOOT_NAMED_INSIDE);
        return sb.toString();
    }

    /** As {@link #lootRank(Item)}, but an empty shulker box goes after everything. */
    int lootRank(LootKind kind) {
        return kind.empty() ? 4 + explorer.savedItemKinds.get().size() : lootRank(kind.item());
    }

    /** Elytra first, then shulker boxes, then netherite armour, then the rest in the items list's order. */
    int lootRank(Item item) {
        if (item == Items.ELYTRA) return 0;
        if (Block.getBlockFromItem(item) instanceof ShulkerBoxBlock) return 1;
        if (item == Items.NETHERITE_HELMET || item == Items.NETHERITE_CHESTPLATE || item == Items.NETHERITE_LEGGINGS || item == Items.NETHERITE_BOOTS) return 2;
        int index = explorer.savedItemKinds.get().indexOf(item);
        return 3 + (index < 0 ? explorer.savedItemKinds.get().size() : index);
    }

    static boolean near(XaeroWaypoints.Spot spot, BlockPos pos, long distance) {
        long dx = spot.x() - pos.getX(), dz = spot.z() - pos.getZ();
        return dx * dx + dz * dz <= distance * distance;
    }

    /** Xaero's Minimap waypoints when it's picked and running, Meteor's otherwise. */
    boolean toXaero() {
        if (explorer.markerTarget.get() != AreaExplorer.MarkerTarget.Xaero) return false;
        FabricLoader loader = FabricLoader.getInstance();
        if (!loader.isModLoaded("xaerominimap") && !loader.isModLoaded("xaerobetterpvp")) {
            if (!warnedNoMinimap) explorer.warning("Xaero's Minimap isn't installed - markers go to Meteor waypoints.");
            warnedNoMinimap = true;
            return false;
        }
        return XaeroWaypoints.isReady();
    }

    /** The Xaero waypoint set a group's markers go into: its own with group-sets, marker-list otherwise. */
    String markerList(String group) {
        if (explorer.groupSets.get()) return group;
        String name = explorer.markerListName.get().trim();
        return name.isEmpty() ? "Area Explorer" : name;
    }

    /**
     * The group a marker is in, told by its name: "Base #3", "Loot: ...", a marker's ("End Portal"),
     * a picked item's; anything else was a custom block.
     */
    Function<String, String> markerGroups() {
        Map<String, String> byName = new HashMap<>();
        for (Item item : explorer.savedItemKinds.get()) byName.put(ExplorerFinds.itemName(item), AreaExplorer.ITEMS_GROUP);
        for (Block block : explorer.customMarkerBlocks.get()) byName.put(block.getName().getString(), AreaExplorer.CUSTOM_GROUP);
        for (AreaExplorer.Marker marker : AreaExplorer.Marker.values()) byName.put(marker.title, marker.group);
        byName.put(FindsArchive.OLD_PLACED_SHULKER, AreaExplorer.Marker.SHULKER.group);
        return name -> {
            if (name.startsWith(AreaExplorer.BASE_PREFIX)) return AreaExplorer.BASES_GROUP;
            if (name.startsWith(LOOT_PREFIX)) return AreaExplorer.ITEMS_GROUP;
            if (name.startsWith(ExplorerFinds.CAT_PREFIX) || name.startsWith(ExplorerFinds.DOG_PREFIX)) return AreaExplorer.PETS_GROUP;
            if (name.startsWith(ExplorerFinds.PEARL_PREFIX)) return AreaExplorer.PEARLS_GROUP;
            return byName.getOrDefault(name, AreaExplorer.CUSTOM_GROUP);
        };
    }

    /** The colour set here for a group's markers; a group this build doesn't know gets the custom blocks' one. */
    int groupColor(String group) {
        for (AreaExplorer.Marker marker : AreaExplorer.Marker.values()) {
            if (marker.group.equals(group)) return explorer.markerColors.get(marker).get().getPacked();
        }
        return (switch (group) {
            case AreaExplorer.BASES_GROUP -> explorer.basesColor;
            case AreaExplorer.ITEMS_GROUP -> explorer.itemsColor;
            case AreaExplorer.PETS_GROUP -> explorer.petsColor;
            case AreaExplorer.PEARLS_GROUP -> explorer.pearlsColor;
            default -> explorer.customColor;
        }).get().getPacked();
    }

    /** Every group's own Xaero set. */
    static Set<String> groupNames() {
        Set<String> names = new HashSet<>(Set.of(AreaExplorer.BASES_GROUP, AreaExplorer.ITEMS_GROUP, AreaExplorer.PETS_GROUP, AreaExplorer.PEARLS_GROUP, AreaExplorer.CUSTOM_GROUP, AreaExplorer.SITE_GROUP));
        for (AreaExplorer.Marker marker : AreaExplorer.Marker.values()) names.add(marker.group);
        return names;
    }

    /** A marker of this name is here already: as near as exploring would have given it its own. */
    boolean markedAlready(String name, BlockPos pos, List<XaeroWaypoints.Spot> spots) {
        return markedAt(name, pos, spots) != null;
    }

    /** {@link #markedAlready}: the marker that's there, or null. */
    XaeroWaypoints.Spot markedAt(String name, BlockPos pos, List<XaeroWaypoints.Spot> spots) {
        for (XaeroWaypoints.Spot spot : spots) {
            boolean same;
            if (name.startsWith(LOOT_PREFIX)) same = spot.name().startsWith(LOOT_PREFIX) && near(spot, pos, 2L * LOOT_RADIUS);
            else if (name.startsWith(ExplorerFinds.PEARL_PREFIX)) same = spot.name().startsWith(ExplorerFinds.PEARL_PREFIX) && near(spot, pos, 2L * ExplorerFinds.PEARL_BUNCH_RADIUS);
            else if (name.startsWith(ExplorerFinds.CAT_PREFIX) || name.startsWith(ExplorerFinds.DOG_PREFIX)) same = spot.name().equals(name) && near(spot, pos, ExplorerFinds.PET_SPACING);
            else same = spot.name().equals(name) && near(spot, pos, explorer.markerSpacing.get());
            if (same) return spot;
        }
        return null;
    }

    /** Markers already there in the current dimension, whichever list they go to. */
    List<XaeroWaypoints.Spot> existingMarkers() {
        if (toXaero()) return XaeroWaypoints.current();
        List<XaeroWaypoints.Spot> spots = new ArrayList<>();
        Dimension dimension = PlayerUtils.getDimension();
        for (Waypoint w : Waypoints.get()) {
            if (w.dimension.get() == dimension) spots.add(new XaeroWaypoints.Spot(w.name.get(), w.pos.get().getX(), w.pos.get().getZ()));
        }
        return spots;
    }

    /** False, and nothing added, for a marker taken out before - here, on the other PC or on the site. */
    boolean addMarker(String group, String name, String initials, String icon, SettingColor color, BlockPos pos) {
        if (removedBefore(name, pos)) return false;
        if (toXaero() && XaeroWaypoints.add(markerList(group), name, initials, pos.getX(), pos.getY(), pos.getZ(), color.getPacked(), !explorer.markersEnabled.get())) return true;

        Waypoint waypoint = new Waypoint.Builder()
            .name(name)
            .icon(icon)
            .pos(pos)
            .dimension(PlayerUtils.getDimension())
            .build();
        waypoint.color.set(new SettingColor(color));
        // Set before adding: adding saves the list
        waypoint.visible.set(explorer.markersEnabled.get());
        Waypoints.get().add(waypoint);
        return true;
    }

    /** A marker taken out here, on the other PC or on the site before, as near as exploring would give it again: not put back. */
    boolean removedBefore(String name, BlockPos pos) {
        var entry = mc.getCurrentServerEntry();
        if (entry == null || mc.world == null) return false;
        List<MarkerDeletions.Removed> removed = AreaExplorer.DELETIONS.removedIn(entry.address.toLowerCase(Locale.ROOT), mc.world.getRegistryKey().getValue().getPath());
        if (removed.isEmpty()) return false;
        List<XaeroWaypoints.Spot> spots = new ArrayList<>();
        for (MarkerDeletions.Removed r : removed) spots.add(new XaeroWaypoints.Spot(r.name(), r.spot().x(), r.spot().z()));
        if (name.startsWith(AreaExplorer.BASE_PREFIX)) {
            long spacing = Math.max(explorer.markerSpacing.get(), explorer.baseRadius.get());
            return spots.stream().anyMatch(spot -> spot.name().startsWith(AreaExplorer.BASE_PREFIX) && near(spot, pos, spacing));
        }
        return markedAlready(name, pos, spots);
    }

    /** What Xaero shows inside the waypoint: the first letters of the first two words, "EP" for End Portal. */
    static String initials(String name) {
        StringBuilder sb = new StringBuilder();
        for (String word : name.trim().split("\\s+")) {
            if (!word.isEmpty() && sb.length() < 2) sb.appendCodePoint(word.codePointAt(0));
        }
        return sb.toString().toUpperCase(Locale.ROOT);
    }
}
