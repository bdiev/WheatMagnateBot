package dev.onfocus.addon.explore;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Favorites of the site the player has been at, by site and find id, until the site says it took their
 * stars off. Kept in a file, so a visit made with the site out of reach still counts after a restart.
 * Used from the game thread and the HTTP thread: every method is synchronized.
 */
public final class VisitedFavorites {
    private final Path file;
    /** "https://site<TAB>42", oldest first. */
    private final Set<String> waiting = new LinkedHashSet<>();
    private boolean loaded;

    public VisitedFavorites(Path file) {
        this.file = file;
    }

    /** A favorite visited: to be told to the site. False if it's waiting already. */
    public synchronized boolean add(String site, String id) {
        load();
        if (!waiting.add(site + "\t" + id)) return false;
        save();
        return true;
    }

    public synchronized boolean contains(String site, String id) {
        load();
        return waiting.contains(site + "\t" + id);
    }

    /** The ids the site hasn't confirmed yet, {@code max} at most. */
    public synchronized List<String> pending(String site, int max) {
        load();
        List<String> ids = new ArrayList<>();
        for (String key : waiting) {
            if (ids.size() >= max) break;
            if (key.startsWith(site + "\t")) ids.add(key.substring(site.length() + 1));
        }
        return ids;
    }

    /** The site took these. */
    public synchronized void confirmed(String site, Collection<String> ids) {
        load();
        boolean changed = false;
        for (String id : ids) changed |= waiting.remove(site + "\t" + id);
        if (changed) save();
    }

    private void load() {
        if (loaded) return;
        loaded = true;
        try {
            if (!Files.exists(file)) return;
            for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
                if (line.split("\t", -1).length == 2) waiting.add(line);
            }
        } catch (IOException ignored) {
            // Nothing remembered: those favorites keep their stars till visited again
        }
    }

    private void save() {
        try {
            Files.createDirectories(file.getParent());
            Path tmp = file.resolveSibling(file.getFileName() + ".tmp");
            Files.writeString(tmp, waiting.isEmpty() ? "" : String.join("\n", waiting) + "\n", StandardCharsets.UTF_8);
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException ignored) {
            // Kept in memory still; the next change writes it again
        }
    }
}
