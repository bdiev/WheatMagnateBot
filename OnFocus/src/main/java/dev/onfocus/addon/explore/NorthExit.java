package dev.onfocus.addon.explore;

/** Tracks the emergency flight beyond the northern edge of the selected area. */
public final class NorthExit {
    public static final int MIN_Y = 320;
    private static final int SPIRAL_EXIT_BLOCKS = 32;
    private static final int MAX_FURTHER_DROP = 16;
    private static final int STALL_TICKS = 60;

    public enum Result { FLY_NORTH, EXITED, LOST_ALTITUDE, STALLED }

    private final double exitZ;
    private final double startY;
    private double progressZ;
    private int ticksWithoutProgress;

    public NorthExit(CoveragePlanner.Area area, double y, double z, double halfWidth) {
        exitZ = area == null ? z - SPIRAL_EXIT_BLOCKS : area.minCZ() * 16.0 - halfWidth;
        startY = y;
        progressZ = z;
    }

    public static boolean needed(double y, double previousY, boolean airborne) {
        return y < MIN_Y && (airborne || previousY >= MIN_Y);
    }

    public Result tick(double y, double z) {
        if (z <= exitZ) return Result.EXITED;
        if (y <= startY - MAX_FURTHER_DROP) return Result.LOST_ALTITUDE;
        if (z <= progressZ - 1) {
            progressZ = z;
            ticksWithoutProgress = 0;
            return Result.FLY_NORTH;
        }
        return ++ticksWithoutProgress >= STALL_TICKS ? Result.STALLED : Result.FLY_NORTH;
    }
}
