package dev.onfocus.addon.xaero;

import dev.onfocus.addon.OnFocusAddon;
import it.unimi.dsi.fastutil.longs.LongCollection;
import it.unimi.dsi.fastutil.longs.LongOpenHashSet;
import net.minecraft.util.math.ChunkPos;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Map;
import java.util.TreeMap;

/**
 * The chunks whose portal squares were deleted for good. XaeroPlus looks for portals in every chunk it
 * gets and keeps no list of chunks to leave alone, so this one is ours: a file for every world of
 * Xaero's map, a line for every chunk: dimension, x and z. Only the game thread uses it.
 */
public final class HiddenPortals {
    private final Path root;
    /** The world whose chunks are loaded: only one is played at a time. */
    private String world;
    private final Map<String, LongOpenHashSet> chunks = new TreeMap<>();
    /** The file is there but couldn't be read: it isn't written over then. */
    private boolean unreadable;

    public HiddenPortals(Path root) {
        this.root = root;
    }

    public boolean contains(String world, String dimension, int x, int z) {
        load(world);
        LongOpenHashSet hidden = chunks.get(dimension);
        return hidden != null && hidden.contains(ChunkPos.toLong(x, z));
    }

    public void hide(String world, String dimension, LongCollection add) {
        if (add.isEmpty()) return;
        load(world);
        if (chunks.computeIfAbsent(dimension, d -> new LongOpenHashSet()).addAll(add)) save();
    }

    public void show(String world, String dimension, LongCollection remove) {
        load(world);
        LongOpenHashSet hidden = chunks.get(dimension);
        if (hidden == null) return;
        int before = hidden.size();
        for (var it = remove.iterator(); it.hasNext(); ) hidden.remove(it.nextLong());
        if (hidden.size() != before) save();
    }

    private void load(String world) {
        if (world.equals(this.world)) return;
        this.world = world;
        chunks.clear();
        unreadable = false;
        Path file = file();
        if (!Files.exists(file)) return;
        try {
            for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
                String[] parts = line.split("\t");
                if (parts.length != 3) continue;
                try {
                    long chunk = ChunkPos.toLong(Integer.parseInt(parts[1]), Integer.parseInt(parts[2]));
                    chunks.computeIfAbsent(parts[0], d -> new LongOpenHashSet()).add(chunk);
                } catch (NumberFormatException e) {
                    // A damaged line costs its own chunk only
                }
            }
        } catch (IOException e) {
            unreadable = true;
            OnFocusAddon.LOG.warn("Can't read the deleted portal squares in {}: the ones deleted now are only kept till the game closes", file, e);
        }
    }

    private void save() {
        if (unreadable) return;
        StringBuilder text = new StringBuilder();
        chunks.forEach((dimension, hidden) -> {
            for (var it = hidden.iterator(); it.hasNext(); ) {
                long chunk = it.nextLong();
                text.append(dimension).append('\t').append(ChunkPos.getPackedX(chunk)).append('\t').append(ChunkPos.getPackedZ(chunk)).append('\n');
            }
        });
        Path file = file();
        Path temp = file.resolveSibling(file.getFileName() + ".tmp");
        try {
            Files.createDirectories(root);
            Files.writeString(temp, text, StandardCharsets.UTF_8);
            Files.move(temp, file, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) {
            OnFocusAddon.LOG.warn("Can't save the deleted portal squares to {}", file, e);
        }
    }

    private Path file() {
        return root.resolve(world.replaceAll("[\\\\/:*?\"<>|]", "_") + ".txt");
    }
}
