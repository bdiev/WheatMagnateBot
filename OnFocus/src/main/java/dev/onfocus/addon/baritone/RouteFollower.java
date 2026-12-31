package dev.onfocus.addon.baritone;

import it.unimi.dsi.fastutil.longs.Long2IntOpenHashMap;
import it.unimi.dsi.fastutil.longs.Long2LongOpenHashMap;
import net.minecraft.block.AbstractFireBlock;
import net.minecraft.block.BlockState;
import net.minecraft.client.MinecraftClient;
import net.minecraft.entity.Entity;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedList;
import java.util.List;
import java.util.PriorityQueue;

/**
 * Turns a route of blocks into the next step along it. Every tick it heads for the furthest point of the route it can reach in
 * a straight line, with room to spare first and squeezing through only when there is none. No step goes into a block, lava or
 * a chunk that hasn't loaded: it waits there instead. Baritone checks its route for a point, not for a player's width, so it
 * can lead through gaps too narrow; then a way around them is searched block by block.
 */
public final class RouteFollower {
    /** Route points looked at ahead, and how far away one may be. */
    private static final int POINTS_AHEAD = 40;
    private static final double REACH = 96;
    /** Free space kept around the player where there is some, and from how far on: next to a wall the start has none. */
    private static final double[] ROOM = {0.45, 0.05};
    private static final double ROOM_FROM = 1.5;
    /** Standing height: the server has the player standing while a durability reset keeps the elytra closed. */
    private static final double TALL = 1.8, FLAT = 0.6, HALF = 0.3;
    private static final MinecraftClient mc = MinecraftClient.getInstance();

    /** How far a way around is searched, in blocks, and how often: it takes a few milliseconds, only while stuck. */
    private static final int DETOUR_REACH = 64, DETOUR_BLOCKS = 60000, DETOUR_EVERY = 10;

    private List<BlockPos> route = List.of();
    /** The way around something the route goes through, empty when there is none. */
    private List<BlockPos> detour = List.of();
    private int detourAt, sinceDetour;
    /** Why the last search for a way around found none, for the log. */
    private String searched = "";
    private int near;
    private final BlockPos.Mutable cursor = new BlockPos.Mutable();
    /** Why it isn't moving, null when it is. */
    public String waits;
    /** Where it heads now, for the log. */
    private Vec3d heading;

    public void reset() {
        route = List.of();
        near = 0;
        waits = null;
        heading = null;
        detour = List.of();
        detourAt = 0;
        sinceDetour = DETOUR_EVERY;
    }

    /** The step for this tick, at most flat blocks sideways and rise blocks up or down. */
    public Vec3d step(List<BlockPos> path, double flat, double rise) {
        waits = null;
        if (path.isEmpty()) {
            waits = "computing the route";
            return Vec3d.ZERO;
        }
        Vec3d pos = mc.player.getPos();
        findNear(path, pos);
        double height = clear(pos, TALL, 0) ? TALL : FLAT;
        if (sinceDetour < DETOUR_EVERY) sinceDetour++;
        Vec3d target = null;
        if (!detour.isEmpty()) {
            target = alongDetour(pos);
            if (target == null) detour = List.of();
        }
        if (target == null) target = target(path, pos, height);
        if (target == null && height == TALL) target = target(path, pos, height = FLAT);
        // The nearest point may have become one behind a wall: what it was heading for is on the route as well
        if (target == null && heading != null && heading.squaredDistanceTo(pos) > 0.01 && reach(pos, heading, FLAT, 0) == heading) target = heading;
        if (target == null && sinceDetour >= DETOUR_EVERY) {
            sinceDetour = 0;
            detour = findDetour(path, pos);
            detourAt = 0;
            if (!detour.isEmpty()) target = alongDetour(pos);
        }
        if (target == null) {
            // Boxed in: Baritone works out another route from here meanwhile
            waits = "no way to the route, " + searched;
            return Vec3d.ZERO;
        }
        if (!detour.isEmpty()) height = FLAT;
        heading = target;
        Vec3d step = limit(target.subtract(pos), flat, rise);
        // The way there is free, but the server moves up or down first and may hit an edge at that: then sideways before that,
        // or the other way round
        for (Vec3d part : new Vec3d[]{step, new Vec3d(step.x, 0, step.z), new Vec3d(0, step.y, 0)})
            for (int i = 0; i < 5; i++, part = part.multiply(0.5)) {
                if (part.lengthSquared() < 1.0E-6) break;
                if (possible(pos, part, height)) return part;
            }
        // Still nothing: around it block by block
        if (detour.isEmpty() && waits == null && sinceDetour >= DETOUR_EVERY) {
            sinceDetour = 0;
            detour = findDetour(path, pos);
            detourAt = 0;
        } else if (!detour.isEmpty()) detour = List.of();
        if (waits == null) waits = "blocked";
        return Vec3d.ZERO;
    }

    /** Whether the player fits all along this way, standing: that's how the server has them while the elytra is closed. */
    public boolean free(Vec3d way) {
        return possible(mc.player.getPos(), way, TALL);
    }

    /** Whether what it heads for can still be reached from the end of this way. */
    public boolean seesFrom(Vec3d way) {
        if (heading == null) return false;
        String waited = waits;
        boolean sees = reach(mc.player.getPos().add(way), heading, FLAT, 0) == heading;
        waits = waited;
        return sees;
    }

    /** Whether what it heads for lies that way and at least as far. */
    public boolean headsAlong(Vec3d way) {
        if (heading == null) return false;
        Vec3d to = heading.subtract(mc.player.getPos());
        double far = way.horizontalLength(), distance = to.horizontalLength();
        return distance >= far && (far < 0.01 || (to.x * way.x + to.z * way.z) / (distance * far) > 0.99);
    }

    /** The step for going down on the landing spot: over it first, then straight down, slowly for the last blocks. */
    public Vec3d land(BlockPos spot, double flat, double rise, double gentle, double gentleBlocks) {
        waits = null;
        Vec3d pos = mc.player.getPos();
        Vec3d over = new Vec3d(spot.getX() + 0.5 - pos.x, 0, spot.getZ() + 0.5 - pos.z);
        if (over.horizontalLength() > 0.05) {
            Vec3d step = limit(over, flat, rise);
            if (possible(pos, step, FLAT)) return step;
        }
        double down = gentleBlocks + rise;
        double gap = -Entity.adjustMovementForCollisions(mc.player, new Vec3d(0, -down, 0), box(pos, FLAT, 0), mc.world, List.of()).y;
        return new Vec3d(0, -Math.min(rise, Math.max(gentle, gap - gentleBlocks)), 0);
    }

    @Override
    public String toString() {
        return "point " + near + " of " + route.size() + (detour.isEmpty() ? "" : ", detour " + detourAt + " of " + detour.size()) + ", heading for " + heading + (waits == null ? "" : ", waits: " + waits);
    }

    private void findNear(List<BlockPos> path, Vec3d pos) {
        boolean same = path == route;
        int from = same ? Math.max(0, near - 20) : 0, to = same ? Math.min(path.size(), near + 200) : path.size();
        route = path;
        double best = Double.MAX_VALUE;
        for (int i = from; i < to; i++) {
            double d = middle(path.get(i)).squaredDistanceTo(pos);
            if (d < best) {
                best = d;
                near = i;
            }
        }
    }

    private Vec3d target(List<BlockPos> path, Vec3d pos, double height) {
        int last = Math.min(near + POINTS_AHEAD, path.size() - 1);
        for (double room : ROOM) {
            for (int i = last; i >= near; i--) {
                Vec3d point = middle(path.get(i));
                double distance = point.distanceTo(pos);
                if (distance > REACH && i > near || distance < 0.05 && i < path.size() - 1) continue;
                Vec3d reached = reach(pos, point, height, room);
                // The nearest point may lie behind: only when it's still to be reached at all
                if (reached != null && (i > near || distance > 1.5 && !passed(path, pos))) return reached;
                if (reached != null && i == path.size() - 1) return reached;
            }
            // Around a tight corner no point itself may be in sight, but some of the line between two is
            for (int i = Math.min(near + 3, path.size() - 1); i > near; i--) {
                Vec3d a = middle(path.get(i - 1)), b = middle(path.get(i));
                int parts = MathHelper.ceil(a.distanceTo(b));
                for (int part = parts - 1; part > 0; part--) {
                    Vec3d point = a.lerp(b, (double) part / parts);
                    // Not back along the line it's already on
                    if (i == near + 1 && point.squaredDistanceTo(a) <= pos.squaredDistanceTo(a) + 0.25) continue;
                    Vec3d reached = reach(pos, point, height, room);
                    if (reached != null) return reached;
                }
            }
        }
        return null;
    }

    /** Whether the nearest point is behind already: the next one is closer from here than from there. */
    private boolean passed(List<BlockPos> path, Vec3d pos) {
        if (near + 1 >= path.size()) return false;
        Vec3d next = middle(path.get(near + 1));
        return next.squaredDistanceTo(pos) < next.squaredDistanceTo(middle(path.get(near)));
    }

    /** The furthest block of the detour in a straight line from here, null at its end or when it got blocked. */
    private Vec3d alongDetour(Vec3d pos) {
        String waited = waits;
        while (detourAt < detour.size() && middle(detour.get(detourAt)).squaredDistanceTo(pos) < 0.01) detourAt++;
        if (detourAt >= detour.size()) return null;
        for (int i = detour.size() - 1; i >= detourAt; i--) {
            Vec3d point = middle(detour.get(i));
            if (reach(pos, point, FLAT, 0) != point) continue;
            waits = waited;
            detourAt = i;
            return point;
        }
        return null;
    }

    /** A block found on the search: steps from the start, and the least the whole way through it can be. */
    private record Found(long block, int steps, int length) {}

    /** Shortest way through free blocks to a point of the route further on, empty if there is none near. */
    private List<BlockPos> findDetour(List<BlockPos> path, Vec3d pos) {
        BlockPos start = BlockPos.ofFloored(pos.x, pos.y + 0.05, pos.z);
        Long2IntOpenHashMap ends = new Long2IntOpenHashMap();
        for (int i = passed(path, pos) || middle(path.get(near)).squaredDistanceTo(pos) < 2.25 ? near + 1 : near; i < Math.min(path.size(), near + POINTS_AHEAD); i++)
            if (path.get(i).isWithinDistance(start, DETOUR_REACH)) ends.put(path.get(i).asLong(), i);
        searched = "no route point within " + DETOUR_REACH + " blocks";
        if (ends.isEmpty()) return List.of();
        Long2LongOpenHashMap from = new Long2LongOpenHashMap();
        // The closest few points show the way, or a big cave would be searched in every direction
        List<BlockPos> guides = new ArrayList<>();
        for (int i : ends.values()) guides.add(path.get(i));
        guides.sort(Comparator.comparingDouble(start::getSquaredDistance));
        if (guides.size() > 6) guides = guides.subList(0, 6);
        PriorityQueue<Found> open = new PriorityQueue<>(Comparator.comparingInt(Found::length));
        from.put(start.asLong(), start.asLong());
        open.add(new Found(start.asLong(), 0, 0));
        while (!open.isEmpty() && from.size() < DETOUR_BLOCKS) {
            Found found = open.poll();
            long at = found.block;
            if (at != start.asLong() && ends.containsKey(at)) {
                LinkedList<BlockPos> way = new LinkedList<>();
                for (long back = at; back != start.asLong(); back = from.get(back)) way.addFirst(BlockPos.fromLong(back));
                // To the middle of its own block first: from its edge the next one may be behind a corner
                way.addFirst(start);
                return new ArrayList<>(way);
            }
            for (Direction side : Direction.values()) {
                long next = BlockPos.offset(at, side);
                BlockPos block = BlockPos.fromLong(next);
                if (from.containsKey(next) || !block.isWithinDistance(start, DETOUR_REACH)
                    || !mc.world.getChunkManager().isChunkLoaded(block.getX() >> 4, block.getZ() >> 4) || !clear(middle(block), FLAT, 0)) continue;
                from.put(next, at);
                int left = Integer.MAX_VALUE;
                for (BlockPos guide : guides) left = Math.min(left, guide.getManhattanDistance(block));
                open.add(new Found(next, found.steps + 1, found.steps + 1 + left));
            }
        }
        searched = "looked at " + from.size() + " blocks for " + ends.size() + " route points";
        return List.of();
    }

    /** The point if the way there is free, the end of the loaded chunks if it's free up to there, null if something is in the way. */
    private Vec3d reach(Vec3d from, Vec3d to, double height, double room) {
        Vec3d way = to.subtract(from);
        double length = way.length();
        int parts = Math.max(1, MathHelper.ceil(length / 0.6));
        Vec3d free = from;
        for (int i = 1; i <= parts; i++) {
            Vec3d at = from.add(way.multiply((double) i / parts));
            if (!mc.world.getChunkManager().isChunkLoaded(MathHelper.floor(at.x) >> 4, MathHelper.floor(at.z) >> 4)) {
                waits = "chunks loading";
                // A block short of the border, as the player's sides reach over it
                double done = free.distanceTo(from);
                return done > 1 ? from.add(way.multiply((done - 1) / length)) : from;
            }
            if (!clear(at, height, length * i / parts > ROOM_FROM ? room : 0)) return null;
            free = at;
        }
        waits = null;
        return to;
    }

    /** Whether the player fits here with this much room around, touching neither blocks nor lava or fire. */
    private boolean clear(Vec3d at, double height, double room) {
        Box box = box(at, height, room - 1.0E-4);
        for (int x = MathHelper.floor(box.minX); x <= MathHelper.floor(box.maxX); x++)
            for (int y = MathHelper.floor(box.minY); y <= MathHelper.floor(box.maxY); y++)
                for (int z = MathHelper.floor(box.minZ); z <= MathHelper.floor(box.maxZ); z++) {
                    BlockState state = mc.world.getBlockState(cursor.set(x, y, z));
                    if (state.isAir()) continue;
                    if (!state.getFluidState().isEmpty() || state.getBlock() instanceof AbstractFireBlock || !state.getCollisionShape(mc.world, cursor).isEmpty()) return false;
                }
        return true;
    }

    /** Whether the server will take this step: it moves the player one axis after another, so a free diagonal isn't enough. */
    private boolean possible(Vec3d pos, Vec3d step, double height) {
        Vec3d end = pos.add(step);
        if (!mc.world.getChunkManager().isChunkLoaded(MathHelper.floor(end.x) >> 4, MathHelper.floor(end.z) >> 4)) return false;
        return slide(step, pos, height).squaredDistanceTo(step) < 1.0E-8 && reach(pos, end, height, 0) == end;
    }

    private Vec3d slide(Vec3d step, Vec3d pos, double height) {
        return Entity.adjustMovementForCollisions(mc.player, step, box(pos, height, 0), mc.world, List.of());
    }

    private static Vec3d limit(Vec3d way, double flat, double rise) {
        double sideways = way.horizontalLength(), up = Math.abs(way.y), share = 1;
        // Not allowed up or down this tick: go on level rather than not at all
        if (rise <= 0) {
            way = new Vec3d(way.x, 0, way.z);
            up = 0;
        }
        if (sideways > flat) share = flat / sideways;
        if (up > rise) share = Math.min(share, rise / up);
        return way.multiply(share);
    }

    private static Box box(Vec3d at, double height, double room) {
        return new Box(at.x - HALF - room, at.y - room, at.z - HALF - room, at.x + HALF + room, at.y + height + room, at.z + HALF + room);
    }

    /** The middle of a route's block, where the player fits if the block is free. */
    private static Vec3d middle(BlockPos pos) {
        return new Vec3d(pos.getX() + 0.5, pos.getY() + 0.1, pos.getZ() + 0.5);
    }
}
