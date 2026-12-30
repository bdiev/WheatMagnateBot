package dev.onfocus.addon.modules;

import dev.onfocus.addon.explore.FindNames;
import dev.onfocus.addon.explore.CoveragePlanner.Area;
import dev.onfocus.addon.explore.FindsArchive;
import dev.onfocus.addon.explore.ItemDetails;
import dev.onfocus.addon.xaero.XaeroWaypoints;
import meteordevelopment.meteorclient.settings.*;
import meteordevelopment.meteorclient.utils.network.Http;
import meteordevelopment.meteorclient.utils.network.MeteorExecutor;
import meteordevelopment.meteorclient.utils.world.Dimension;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.block.entity.BlockEntity;
import net.minecraft.block.entity.SignBlockEntity;
import net.minecraft.block.entity.SignText;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.network.PlayerListEntry;
import net.minecraft.component.DataComponentTypes;
import net.minecraft.entity.Entity;
import net.minecraft.entity.ItemEntity;
import net.minecraft.entity.passive.CatEntity;
import net.minecraft.entity.passive.TameableEntity;
import net.minecraft.entity.passive.WolfEntity;
import net.minecraft.entity.player.PlayerEntity;
import net.minecraft.entity.projectile.thrown.EnderPearlEntity;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.Registries;
import net.minecraft.text.Text;
import net.minecraft.util.Formatting;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.ChunkPos;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.chunk.WorldChunk;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/** What Area Explorer finds on its way - signs, items on the ground, named pets, resting pearls - and the file of a run's finds. */
final class ExplorerFinds {
    private final MinecraftClient mc = MinecraftClient.getInstance();
    private final AreaExplorer explorer;

    ExplorerFinds(AreaExplorer explorer) {
        this.explorer = explorer;
    }

    static final DateTimeFormatter SIGN_FILE_TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd_HH-mm-ss");
    static final DateTimeFormatter SIGN_TIME = DateTimeFormatter.ofPattern("HH:mm:ss");
    static final int MAX_NAMED_ITEM_KINDS = 4;
    /** How often the entities around the player are checked for items. */
    static final int ITEM_CHECK_INTERVAL_TICKS = 20;
    static final int FOUND_FILE_INTERVAL_TICKS = 20 * 20;
    static final int ARCHIVE_INTERVAL_TICKS = 30 * 20;

    // Signs

    void scanLoadedChunksForSigns() {
        if (!explorer.saveSigns.get()) return;
        ChunkPos p = mc.player.getChunkPos();
        int r = explorer.measureRadius() + 1;
        for (int cx = p.x - r; cx <= p.x + r; cx++) {
            for (int cz = p.z - r; cz <= p.z + r; cz++) {
                WorldChunk chunk = mc.world.getChunkManager().getWorldChunk(cx, cz);
                if (chunk != null) scanChunkForSigns(chunk);
            }
        }
    }

    /** Writes every sign in the chunk with any text on it that isn't written yet. */
    void scanChunkForSigns(WorldChunk chunk) {
        StringBuilder out = explorer.signLog;
        int before = out.length();
        for (BlockEntity be : chunk.getBlockEntities().values()) {
            if (!(be instanceof SignBlockEntity sign)) continue;
            BlockPos pos = sign.getPos();
            if (explorer.savedSigns.contains(pos.asLong())) continue;
            String front = signText(sign.getFrontText()), back = signText(sign.getBackText());
            if (front.isEmpty() && back.isEmpty()) continue;
            if (isIglooSign(front, back)) continue;
            explorer.savedSigns.add(pos.asLong());

            String kind = sign.getCachedState().getBlock().getName().getString();
            out.append(entryLine(explorer.savedSigns.size(), pos, kind));
            if (back.isEmpty()) out.append(FindsArchive.signBox(front, null));
            else if (front.isEmpty()) out.append(FindsArchive.signBox(back, "back"));
            else out.append(FindsArchive.signBox(front, "front")).append(FindsArchive.signBox(back, "back"));
            out.append('\n');
            explorer.siteWork.archiveFind(new FindsArchive.Find(FindsArchive.Kind.SIGN, pos.getX(), pos.getY(), pos.getZ(), LocalDateTime.now(), kind, 0, back, front));

            if (explorer.signsInChat.get()) explorer.info("Sign at (highlight)%d, %d, %d(default): %s", pos.getX(), pos.getY(), pos.getZ(),
                String.join(" | ", (front.isEmpty() ? back : front).lines().toList()));
        }
        if (out.length() > before) explorer.foundFileDirty = true;
    }

    /** "#12   X 1234      Y 64    Z -5678       Oak Sign · 18:31:05" */
    static String entryLine(int number, BlockPos pos, String what) {
        return entryLine(number, pos, what, LocalTime.now());
    }

    static String entryLine(int number, BlockPos pos, String what, LocalTime time) {
        return "#%-5d X %-9d Y %-5d Z %-9d %s · %s\n".formatted(number, pos.getX(), pos.getY(), pos.getZ(),
            what, time.format(SIGN_TIME));
    }

    /**
     * Items go in the order they're picked in the items list - in the items' section and in the file
     * name. One taken off the list since it was found goes last.
     */
    int itemRank(Item item) {
        int rank = explorer.savedItemKinds.get().indexOf(item);
        return rank < 0 ? Integer.MAX_VALUE : rank;
    }

    /** The items' section, numbered in the order it's sorted in. */
    String itemLog() {
        List<AreaExplorer.FoundItem> sorted = new ArrayList<>(explorer.foundItems);
        sorted.sort(Comparator.comparingInt(found -> itemRank(found.item())));
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < sorted.size(); i++) {
            AreaExplorer.FoundItem found = sorted.get(i);
            sb.append(entryLine(i + 1, found.pos(), found.what(), found.time()));
            if (!found.details().isEmpty()) sb.append(AreaExplorer.SIGN_INDENT).append(found.details()).append('\n');
        }
        return sb.toString();
    }

    /** "2 bases, 3 signs, 1 item" - bases only once found, items only with item saving on. */
    String foundSummary() {
        String signs = explorer.savedSigns.size() + (explorer.savedSigns.size() == 1 ? " sign" : " signs");
        if (explorer.basesFound > 0) signs = explorer.basesFound + (explorer.basesFound == 1 ? " base, " : " bases, ") + signs;
        if (!explorer.saveItems.get() && explorer.savedItems.isEmpty()) return signs;
        return signs + ", " + explorer.savedItems.size() + (explorer.savedItems.size() == 1 ? " item" : " items");
    }

    // Items on the ground

    /**
     * Writes and marks the picked items lying around the player that aren't written or marked yet,
     * and shulker boxes and bundles holding any. Entities don't come with the chunk, so they're polled.
     */
    void scanItems() {
        boolean save = explorer.saveItems.get(), mark = explorer.markerWork.markingItems();
        if ((!save && !mark) || ++explorer.itemCheckTicks < ITEM_CHECK_INTERVAL_TICKS) return;
        explorer.itemCheckTicks = 0;
        Set<Item> kinds = new HashSet<>(explorer.savedItemKinds.get());
        if (kinds.isEmpty()) return;

        int before = explorer.foundItems.size();
        for (Entity entity : mc.world.getEntities()) {
            if (!(entity instanceof ItemEntity itemEntity)) continue;
            ItemStack stack = itemEntity.getStack();
            if (stack.isEmpty()) continue;
            if (!kinds.contains(stack.getItem()) && ItemDetails.contents(stack).stream().noneMatch(s -> kinds.contains(s.getItem()))) continue;
            if (explorer.isPlayerDrop(entity)) continue;

            BlockPos pos = entity.getBlockPos();
            String details = ItemDetails.of(stack);
            if (mark && explorer.markedItems.add(entity.getUuid())) {
                Map<Item, Integer> inside = new HashMap<>();
                for (ItemStack s : ItemDetails.contents(stack)) inside.merge(s.getItem(), s.getCount(), Integer::sum);
                explorer.markerWork.addToLoot(explorer.markerWork.lootPiles, stack.getItem(), stack.getCount(), pos, details.equals(ItemDetails.EMPTY), inside);
            }
            if (!save || !explorer.savedItems.add(entity.getUuid())) continue;

            // Diamond ×12 "Renamed one"
            String what = itemName(stack.getItem()) + " ×" + stack.getCount();
            if (stack.contains(DataComponentTypes.CUSTOM_NAME)) what += " \"" + Formatting.strip(stack.getName().getString()) + "\"";
            explorer.foundItems.add(new AreaExplorer.FoundItem(stack.getItem(), pos, what, LocalTime.now(), details));
            explorer.itemCounts.merge(stack.getItem(), stack.getCount(), Integer::sum);
            String label = stack.contains(DataComponentTypes.CUSTOM_NAME) ? Formatting.strip(stack.getName().getString()) : "";
            explorer.siteWork.archiveFind(new FindsArchive.Find(FindsArchive.Kind.ITEM, pos.getX(), pos.getY(), pos.getZ(), LocalDateTime.now(),
                itemName(stack.getItem()), stack.getCount(), label, details, entity.getUuid().toString()));

            if (explorer.itemsInChat.get()) explorer.info("Item at (highlight)%d, %d, %d(default): %s%s", pos.getX(), pos.getY(), pos.getZ(), what,
                details.isEmpty() ? "" : " (" + details + ")");
        }
        if (explorer.foundItems.size() > before) explorer.foundFileDirty = true;
        if (mark) explorer.markerWork.markLootPiles(false);
    }

    // Named pets

    static final String CAT_PREFIX = "Cat: ", DOG_PREFIX = "Dog: ";
    /** A pet within this many blocks of a marker with its name is the one marked: it walked a little since. */
    static final int PET_SPACING = 48;

    boolean markingPets() {
        return explorer.autoMarkers.get() && explorer.markPets.get();
    }

    /**
     * Marks the cats and dogs someone has named around the player, one marker per pet, named after it
     * and its owner. Entities don't come with the chunk, so they're polled, like the items. A pet whose
     * owner's name is still being looked up is marked on a later scan, once it's known.
     */
    void scanPets() {
        if ((!markingPets() && !markingPearls()) || ++explorer.petCheckTicks < ITEM_CHECK_INTERVAL_TICKS) return;
        explorer.petCheckTicks = 0;
        if (markingPearls()) scanPearls();
        if (!markingPets()) return;
        for (Entity entity : mc.world.getEntities()) {
            String kind = entity instanceof CatEntity ? "Cat" : entity instanceof WolfEntity ? "Dog" : null;
            if (kind == null || !entity.hasCustomName() || explorer.markedPets.contains(entity.getUuid())) continue;
            TameableEntity pet = (TameableEntity) entity;
            UUID ownerId = pet.getOwnerUuid();
            String owner = ownerId == null ? "" : ownerName(ownerId);
            if (owner == null) continue;
            explorer.markedPets.add(entity.getUuid());
            String petName = cleanName(Formatting.strip(entity.getCustomName().getString())).trim();
            if (!petName.isEmpty()) placePetMarker(kind, petName, owner, pet);
        }
    }

    /** Owners' names by UUID; "" when Mojang doesn't know it (a cracked server's player). Kept for the session. */
    static final Map<UUID, String> OWNER_NAMES = new ConcurrentHashMap<>();
    static final Set<UUID> OWNER_LOOKUPS = ConcurrentHashMap.newKeySet();

    static class ProfileResponse {
        public String name;
    }

    /**
     * The owner's nickname as Meteor's Entity Owner finds it: the player nearby or in the tab list,
     * else asked of Mojang by UUID, off the game thread. Null while that's under way, "" if unknown.
     */
    String ownerName(UUID uuid) {
        PlayerEntity player = mc.world.getPlayerByUuid(uuid);
        if (player != null) return player.getName().getString();
        PlayerListEntry entry = mc.getNetworkHandler() == null ? null : mc.getNetworkHandler().getPlayerListEntry(uuid);
        if (entry != null) return entry.getProfile().getName();
        String known = OWNER_NAMES.get(uuid);
        if (known != null) return known;
        if (OWNER_LOOKUPS.add(uuid)) {
            MeteorExecutor.execute(() -> {
                String name = "";
                try {
                    ProfileResponse res = Http.get("https://sessionserver.mojang.com/session/minecraft/profile/" + uuid.toString().replace("-", ""))
                        .sendJson(ProfileResponse.class);
                    if (res != null && res.name != null) name = res.name;
                } catch (RuntimeException ignored) {
                }
                OWNER_NAMES.put(uuid, name);
                OWNER_LOOKUPS.remove(uuid);
            });
        }
        return null;
    }

    void placePetMarker(String kind, String petName, String owner, TameableEntity pet) {
        String name = kind + ": " + petName + (owner.isEmpty() ? "" : " (" + owner + ")");
        BlockPos pos = pet.getBlockPos();
        for (XaeroWaypoints.Spot spot : explorer.markerWork.existingMarkers()) {
            if (spot.name().equals(name) && ExplorerMarkers.near(spot, pos, PET_SPACING)) return;
        }
        if (!explorer.markerWork.addMarker(AreaExplorer.PETS_GROUP, name, kind.substring(0, 1), "circle", explorer.petsColor.get(), pos)) return;
        String details = !pet.isTamed() ? "not tamed"
            : (owner.isEmpty() ? "tamed, owner unknown" : "tamed by " + owner) + (pet.isInSittingPose() ? ", sitting" : "");
        explorer.report("Marked (highlight)%s(default) (%s) at (highlight)%d, %d, %d(default).", name, details, pos.getX(), pos.getY(), pos.getZ());
        // Into the all-finds file too, and so to the site: "Named Cat", with the pet's name for its label
        explorer.siteWork.archiveFind(new FindsArchive.Find(FindsArchive.Kind.MARKER, pos.getX(), pos.getY(), pos.getZ(), LocalDateTime.now(),
            "Named " + kind, 0, petName, details));
    }

    // Thrown pearls

    static final String PEARL_PREFIX = "Pearl";
    /** Pearls this close together are one bunch, one marker: a stasis chamber's row. */
    static final int PEARL_BUNCH_RADIUS = 16;
    /** A pearl moved less than this since the last scan is lying still. */
    static final double PEARL_STILL_DISTANCE = 1;

    boolean markingPearls() {
        return explorer.autoMarkers.get() && explorer.markPearls.get();
    }

    record StillPearl(BlockPos pos, String thrower, boolean inWater) {}

    /**
     * Marks the thrown ender pearls around the player that lie still - a stasis chamber's - a marker per
     * bunch. One seen at about the same spot a scan ago is still; one flying past isn't marked. Who threw
     * it the game only knows when they were near as it was thrown, as for Meteor's own nametags.
     */
    void scanPearls() {
        Map<UUID, Vec3d> seen = new HashMap<>();
        List<StillPearl> still = new ArrayList<>();
        for (Entity entity : mc.world.getEntities()) {
            if (!(entity instanceof EnderPearlEntity pearl) || explorer.markedPearls.contains(entity.getUuid())) continue;
            Vec3d at = entity.getPos(), before = explorer.pearlsSeen.get(entity.getUuid());
            if (before == null || before.squaredDistanceTo(at) > PEARL_STILL_DISTANCE * PEARL_STILL_DISTANCE) {
                seen.put(entity.getUuid(), at);
                continue;
            }
            explorer.markedPearls.add(entity.getUuid());
            String thrower = pearl.getOwner() instanceof PlayerEntity player ? player.getName().getString() : "";
            still.add(new StillPearl(entity.getBlockPos(), thrower, entity.isTouchingWater()));
        }
        // Pearls gone from view are forgotten: one back later is looked at afresh
        explorer.pearlsSeen.clear();
        explorer.pearlsSeen.putAll(seen);

        List<List<StillPearl>> bunches = new ArrayList<>();
        for (StillPearl pearl : still) {
            List<StillPearl> bunch = null;
            for (List<StillPearl> b : bunches) {
                if (b.getFirst().pos().isWithinDistance(pearl.pos(), PEARL_BUNCH_RADIUS)) bunch = b;
            }
            if (bunch == null) bunches.add(bunch = new ArrayList<>());
            bunch.add(pearl);
        }
        bunches.forEach(this::placePearlMarker);
    }

    void placePearlMarker(List<StillPearl> bunch) {
        BlockPos pos = bunch.getFirst().pos();
        for (XaeroWaypoints.Spot spot : explorer.markerWork.existingMarkers()) {
            if (spot.name().startsWith(PEARL_PREFIX) && ExplorerMarkers.near(spot, pos, 2L * PEARL_BUNCH_RADIUS)) return;
        }
        Set<String> throwers = new LinkedHashSet<>();
        boolean inWater = false;
        for (StillPearl pearl : bunch) {
            if (!pearl.thrower().isEmpty()) throwers.add(pearl.thrower());
            inWater |= pearl.inWater();
        }
        String who = String.join(", ", throwers);
        // Pearls ×3 (Steve)
        String name = (bunch.size() == 1 ? PEARL_PREFIX : PEARL_PREFIX + "s ×" + bunch.size()) + (who.isEmpty() ? "" : " (" + who + ")");
        if (!explorer.markerWork.addMarker(AreaExplorer.PEARLS_GROUP, name, "EP", "circle", explorer.pearlsColor.get(), pos)) return;
        String details = (bunch.size() == 1 ? "1 pearl" : bunch.size() + " pearls")
            + (inWater ? ", in water - a stasis chamber" : "")
            + (who.isEmpty() ? ", thrower unknown" : ", thrown by " + who);
        explorer.report("Marked (highlight)%s(default) at (highlight)%d, %d, %d(default): %s.", name, pos.getX(), pos.getY(), pos.getZ(), details);
        // Into the all-finds file too, and so to the site
        explorer.siteWork.archiveFind(new FindsArchive.Find(FindsArchive.Kind.MARKER, pos.getX(), pos.getY(), pos.getZ(), LocalDateTime.now(),
            "Thrown Pearl", 0, "", details));
    }

    /** An item's name as the game shows it, clean: see {@link #cleanName}. */
    static String itemName(Item item) {
        return cleanName(item.getName().getString());
    }

    /**
     * A name without the § colour codes a resource pack or the server's translations may put in it
     * ("Golden Apple §f(§f§f)"), and without the empty brackets those leave: the site matches names
     * to item pictures and values, and the files stay readable.
     */
    static String cleanName(String name) {
        return FindNames.clean(name);
    }

    /** The sign every igloo's basement comes with: "<----" over "---->", the other side blank. The world wrote it, not a player. */
    static boolean isIglooSign(String front, String back) {
        String igloo = "<----\n---->";
        return front.isEmpty() ? back.equals(igloo) : back.isEmpty() && front.equals(igloo);
    }

    /** The sign's non-blank lines, one per line, or empty. */
    static String signText(SignText text) {
        List<String> lines = new ArrayList<>(4);
        for (Text line : text.getMessages(false)) {
            String s = Formatting.strip(line.getString()); // legacy § colour codes some servers put in
            s = s == null ? "" : s.strip();
            if (!s.isEmpty()) lines.add(s);
        }
        return String.join("\n", lines);
    }

    /** The file's heading: what server and dimension it's from and when the run started. */
    String signFileHeader(String server) {
        List<String> found = new ArrayList<>();
        if (explorer.markerWork.markingBases() && explorer.basesToFile.get()) found.add("BASES");
        if (explorer.saveSigns.get()) found.add("SIGNS");
        if (explorer.saveItems.get()) found.add("ITEMS");
        String what = found.isEmpty() ? "FINDS" : found.size() == 1 ? found.getFirst()
            : String.join(", ", found.subList(0, found.size() - 1)) + " AND " + found.getLast();
        List<String> rows = List.of(
            what + " FOUND BY AREA EXPLORER",
            "",
            "Server:      " + server,
            "Dimension:   " + FindsArchive.prettyName(mc.world.getRegistryKey().getValue().getPath()),
            "Started:     " + LocalDateTime.now().format(AreaExplorer.SIGN_DATE_TIME)
        );
        int width = 50;
        for (String row : rows) width = Math.max(width, row.length());

        StringBuilder sb = new StringBuilder("╔").append("═".repeat(width + 4)).append("╗\n");
        for (String row : rows) sb.append("║  ").append(row).append(" ".repeat(width - row.length())).append("  ║\n");
        return sb.append("╚").append("═".repeat(width + 4)).append("╝\n\n").toString();
    }

    /**
     * "2 bases, 2 elytra, 1 shulker box, 12 diamond - " for the start of the file name: bases, then
     * the items in the items list's order; empty with nothing of that found.
     */
    String itemCountPrefix() {
        if (explorer.itemCounts.isEmpty() && explorer.basesFound == 0) return "";
        List<Map.Entry<Item, Integer>> counts = new ArrayList<>(explorer.itemCounts.entrySet());
        counts.sort(Comparator.<Map.Entry<Item, Integer>>comparingInt(e -> itemRank(e.getKey()))
            .thenComparing(Map.Entry.<Item, Integer>comparingByValue().reversed()));
        StringBuilder sb = new StringBuilder();
        if (explorer.basesFound > 0) sb.append(explorer.basesFound).append(explorer.basesFound == 1 ? " base" : " bases").append(counts.isEmpty() ? "" : ", ");
        for (int i = 0; i < counts.size(); i++) {
            // Keeps the name short enough for Windows
            if (i == MAX_NAMED_ITEM_KINDS) {
                sb.append(", +").append(counts.size() - i).append(" more");
                break;
            }
            if (i > 0) sb.append(", ");
            // Item ids are safe in a file name already: "shulker_box" -> "shulker box"
            sb.append(counts.get(i).getValue()).append(' ').append(Registries.ITEM.getId(counts.get(i).getKey()).getPath().replace('_', ' '));
        }
        return sb.append(" - ").toString();
    }

    /** Writes the whole file again: heading, the bases, the signs, the items on the ground under them, and the footer if given. */
    void writeFoundFile(String footer) {
        if (explorer.signWriteFailed) return;
        Path renameFrom = null;
        if (explorer.signFile == null) {
            var server = mc.getCurrentServerEntry();
            String where = server != null ? server.address : "singleplayer";
            String dimension = mc.world.getRegistryKey().getValue().getPath();
            Path dir = FabricLoader.getInstance().getGameDir().resolve("onfocus").resolve("signs").resolve(AreaExplorer.fileSafe(where));
            explorer.fileBaseName = LocalDateTime.now().format(SIGN_FILE_TIME) + "_" + AreaExplorer.fileSafe(dimension) + ".txt";
            explorer.signFile = dir.resolve(itemCountPrefix() + explorer.fileBaseName);
            explorer.fileHeader = signFileHeader(server != null ? server.address : "Singleplayer");
            explorer.report("Saving finds to (highlight)%s(default).", explorer.signFile);
        } else {
            // The name tells what items it holds, so it changes as they're found
            Path renamed = explorer.signFile.resolveSibling(itemCountPrefix() + explorer.fileBaseName);
            if (!renamed.equals(explorer.signFile)) {
                renameFrom = explorer.signFile;
                explorer.signFile = renamed;
            }
        }
        StringBuilder text = new StringBuilder(explorer.fileHeader);
        if (explorer.basesFound > 0) text.append(FindsArchive.sectionTitle("BASES", explorer.basesFound)).append(explorer.baseLog);
        if (explorer.saveSigns.get() || !explorer.savedSigns.isEmpty()) text.append(FindsArchive.sectionTitle("SIGNS", explorer.savedSigns.size())).append(explorer.signLog);
        // Each sign ends with a blank line already, so the items' title sits apart from them
        if (explorer.saveItems.get() || !explorer.savedItems.isEmpty()) text.append(FindsArchive.sectionTitle("ITEMS ON THE GROUND", explorer.savedItems.size())).append(itemLog()).append('\n');
        if (footer != null) text.append(footer);
        // Megabytes with a lot of signs: written off the game thread, in order with the rest of the files
        Path file = explorer.signFile, from = renameFrom;
        String content = text.toString();
        AreaExplorer.FILES.execute(() -> {
            try {
                Files.createDirectories(file.getParent());
                if (from != null && Files.exists(from)) Files.move(from, file, StandardCopyOption.REPLACE_EXISTING);
                Files.writeString(file, content, StandardCharsets.UTF_8, StandardOpenOption.CREATE,
                    StandardOpenOption.TRUNCATE_EXISTING, StandardOpenOption.WRITE);
            } catch (IOException e) {
                AreaExplorer.FILE_LOG.error("Writing signs failed", e);
                mc.execute(() -> {
                    if (explorer.signWriteFailed) return;
                    explorer.signWriteFailed = true;
                    explorer.error("Couldn't write the sign file: %s", e.getMessage());
                });
            }
        });
    }

    /** Writes the run's file if it has new finds, and the all-finds file every so often. */
    void tickFindFiles() {
        if (explorer.foundFileDirty && ++explorer.foundFileTicks >= FOUND_FILE_INTERVAL_TICKS) flushFoundFile();
        if (explorer.siteFindTicks > 0 && --explorer.siteFindTicks == 0) explorer.siteWork.flushSiteFinds();
        if (++explorer.archiveTicks >= ARCHIVE_INTERVAL_TICKS) {
            explorer.archiveTicks = 0;
            // In case Xaero's waypoints weren't there yet when the run started
            explorer.markerWork.importMarkerWaypoints();
            explorer.siteWork.flushArchive();
            explorer.siteWork.syncSite();
        }
    }

    void flushFoundFile() {
        explorer.foundFileTicks = 0;
        if (!explorer.foundFileDirty) return;
        explorer.foundFileDirty = false;
        writeFoundFile(null);
    }
}
