package dev.onfocus.addon.wither;

import java.util.Arrays;

/**
 * A cube of blocks around the player, and how many blocks have to be placed one against another to get
 * one to each spot in it. That is how obsidian gets up to a wither hovering over open ground.
 */
public final class SupportField {
    /** A block can be placed here. */
    public static final byte FREE = 1;
    /** A block to place others against. */
    public static final byte SOLID = 2;

    public final int size;
    private final byte[] cells;
    private final int[] cost, from, queue;

    public SupportField(int radius) {
        size = radius * 2 + 1;
        int volume = size * size * size;
        cells = new byte[volume];
        cost = new int[volume];
        from = new int[volume];
        queue = new int[volume];
    }

    public int index(int x, int y, int z) {
        return (y * size + z) * size + x;
    }

    public void set(int index, byte value) {
        cells[index] = value;
    }

    /** Works the costs out. @param anywhere whether blocks can be placed in mid-air */
    public void solve(int maxBlocks, boolean anywhere) {
        Arrays.fill(cost, 0);
        int head = 0, tail = 0;
        for (int i = 0; i < cells.length; i++) {
            if (cells[i] != FREE || !anywhere && !besideSolid(i)) continue;
            cost[i] = 1;
            from[i] = -1;
            queue[tail++] = i;
        }
        while (head < tail) {
            int cell = queue[head++];
            if (cost[cell] >= maxBlocks) continue;
            for (int side = 0; side < 6; side++) {
                int next = neighbour(cell, side);
                if (next < 0 || cells[next] != FREE || cost[next] != 0) continue;
                cost[next] = cost[cell] + 1;
                from[next] = cell;
                queue[tail++] = next;
            }
        }
    }

    /** @return blocks to place to have one there, itself included; 0 if it can't be done */
    public int cost(int index) {
        return cost[index];
    }

    /** @return the block to place first to get one to {@code index} in the end */
    public int first(int index) {
        while (from[index] >= 0) index = from[index];
        return index;
    }

    /** Whether getting a block to {@code index} means placing one at {@code other} on the way. */
    public boolean passes(int index, int other) {
        for (int cell = index; cell >= 0; cell = from[cell]) if (cell == other) return true;
        return false;
    }

    private boolean besideSolid(int index) {
        for (int side = 0; side < 6; side++) {
            int next = neighbour(index, side);
            if (next >= 0 && cells[next] == SOLID) return true;
        }
        return false;
    }

    private int neighbour(int index, int side) {
        int x = index % size, z = index / size % size, y = index / (size * size);
        return switch (side) {
            case 0 -> y > 0 ? index - size * size : -1;
            case 1 -> y < size - 1 ? index + size * size : -1;
            case 2 -> z > 0 ? index - size : -1;
            case 3 -> z < size - 1 ? index + size : -1;
            case 4 -> x > 0 ? index - 1 : -1;
            default -> x < size - 1 ? index + 1 : -1;
        };
    }
}
