package dev.onfocus.addon.sponge;

/**
 * A cube of blocks around the player and what a sponge placed in it would do, by the game's own rules:
 * it takes up to 64 water blocks no more than 6 steps away, going from water to water, and then every
 * hole with two sources beside it and a floor (or a source) under it becomes a source again.
 */
public final class SpongeField {
    /** How far from the sponge the simulation looks: the farthest water taken, and its neighbours. */
    public static final int MARGIN = 7;
    private static final int MAX_DEPTH = 6;
    /** With the sponge itself. */
    private static final int MAX_BLOCKS = 65;

    /** Water a sponge takes: water itself, water plants, bubble columns, waterlogged blocks. */
    public static final byte WATER = 1;
    /** A water source, not flowing water. */
    public static final byte SOURCE = 2;
    /** A block that new sources can form on. */
    public static final byte SOLID = 4;

    /**
     * What a sponge does at one spot.
     *
     * @param sources sources gone at first, the one the sponge itself replaces included
     * @param lasting sources still gone after the water around has filled up the holes
     * @param cells   indexes of all the water blocks gone, the sponge's own included
     */
    public record Drain(int sources, int lasting, int[] cells) {}

    public final int size;
    private final byte[] flags;
    /** The order the game goes through the neighbours in: down, up, north, south, west, east. */
    private final int[] steps;
    private final int[] visited, gone, refilled;
    private final int[] queue, depth;
    private int stamp;

    /** @param radius blocks on each side of the center; spots closer than {@link #MARGIN} to the edge can't be simulated */
    public SpongeField(int radius) {
        size = radius * 2 + 1;
        int volume = size * size * size;
        flags = new byte[volume];
        visited = new int[volume];
        gone = new int[volume];
        refilled = new int[volume];
        queue = new int[volume];
        depth = new int[volume];
        steps = new int[]{-size * size, size * size, -size, size, -1, 1};
    }

    public int index(int x, int y, int z) {
        return (y * size + z) * size + x;
    }

    public void set(int index, int value) {
        flags[index] = (byte) value;
    }

    public boolean is(int index, byte flag) {
        return (flags[index] & flag) != 0;
    }

    /** Whether a sponge there would touch water: otherwise it does nothing. */
    public boolean touchesWater(int index) {
        for (int step : steps) if (is(index + step, WATER)) return true;
        return false;
    }

    public Drain drain(int sponge) {
        stamp++;
        int head = 0, tail = 0, blocks = 0, taken = 0, sources = 0;
        int[] cells = new int[MAX_BLOCKS];
        queue[tail] = sponge;
        depth[tail++] = 0;
        visited[sponge] = stamp;
        if (is(sponge, WATER)) {
            cells[taken++] = sponge;
            if (is(sponge, SOURCE)) sources++;
        }

        while (head < tail) {
            int cell = queue[head];
            int far = depth[head++];
            if (cell != sponge) {
                if (!is(cell, WATER)) continue;
                gone[cell] = stamp;
                cells[taken++] = cell;
                if (is(cell, SOURCE)) sources++;
            }
            if (++blocks >= MAX_BLOCKS) break;
            if (far >= MAX_DEPTH) continue;
            for (int step : steps) {
                int next = cell + step;
                if (visited[next] == stamp) continue;
                visited[next] = stamp;
                queue[tail] = next;
                depth[tail++] = far + 1;
            }
        }
        cells = java.util.Arrays.copyOf(cells, taken);
        return new Drain(sources, sources - refill(sponge, cells), cells);
    }

    /** Lets the water around fill the holes up. @return how many of the sources taken are back */
    private int refill(int sponge, int[] cells) {
        int back = 0;
        boolean changed = true;
        while (changed) {
            changed = false;
            for (int cell : cells) {
                if (cell == sponge || refilled[cell] == stamp) continue;
                int below = cell + steps[0];
                if (below != sponge && !is(below, SOLID) && !sourceNow(below, sponge)) continue;
                int beside = 0;
                for (int i = 2; i < 6; i++) if (sourceNow(cell + steps[i], sponge)) beside++;
                if (beside < 2) continue;
                refilled[cell] = stamp;
                if (is(cell, SOURCE)) back++;
                changed = true;
            }
        }
        return back;
    }

    private boolean sourceNow(int cell, int sponge) {
        if (cell == sponge) return false;
        return refilled[cell] == stamp || is(cell, SOURCE) && gone[cell] != stamp;
    }
}
