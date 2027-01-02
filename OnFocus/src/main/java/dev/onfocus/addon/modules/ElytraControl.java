package dev.onfocus.addon.modules;

import dev.onfocus.addon.ui.Readiness;
import dev.onfocus.addon.ModuleLog;
import dev.onfocus.addon.OnFocusAddon;
import dev.onfocus.addon.baritone.BaritoneFlight;
import dev.onfocus.addon.baritone.RouteFollower;
import dev.onfocus.addon.work.ChestSwap;
import meteordevelopment.meteorclient.events.entity.player.PlayerMoveEvent;
import meteordevelopment.meteorclient.events.packets.PacketEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.mixin.PlayerMoveC2SPacketAccessor;
import meteordevelopment.meteorclient.mixininterface.IVec3d;
import meteordevelopment.meteorclient.pathing.BaritoneUtils;
import meteordevelopment.meteorclient.settings.*;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.systems.modules.world.Timer;
import meteordevelopment.meteorclient.utils.player.Rotations;
import meteordevelopment.orbit.EventHandler;
import meteordevelopment.orbit.EventPriority;
import net.minecraft.client.network.PlayerListEntry;
import net.minecraft.component.DataComponentTypes;
import net.minecraft.entity.Entity;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.entity.LivingEntity;
import net.minecraft.entity.effect.StatusEffects;
import net.minecraft.item.ItemStack;
import net.minecraft.network.packet.c2s.play.ClientCommandC2SPacket;
import net.minecraft.network.packet.c2s.play.PlayerMoveC2SPacket;
import net.minecraft.network.packet.s2c.common.DisconnectS2CPacket;
import net.minecraft.network.packet.s2c.play.EntityDamageS2CPacket;
import net.minecraft.network.packet.s2c.play.PlayerPositionLookS2CPacket;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.World;

import java.util.List;
import java.util.Locale;

/**
 * Elytra flight in the style of RusherHack's Control mode: no fireworks, no gliding physics - the
 * player moves at a set speed where the movement keys point, climbs on jump, sinks on sneak and
 * hovers otherwise. Steering by yaw plus the forward key is all it needs, so Area Explorer can
 * drive it.
 * <p>
 * Durability saver: the server takes 1 durability on every 20th tick of an unbroken glide
 * ({@code LivingEntity.tickGliding}), and the tick count starts over whenever the player isn't
 * gliding for a tick. A START_FALL_FLYING sent while already gliding makes the server stop the
 * glide ({@code checkGliding} fails, so it calls {@code stopGliding}); the next one starts it again.
 * Closing and reopening like that every few ticks keeps the count from ever reaching 20, so the
 * elytra isn't worn at all. Movement is set by this module either way, so the client keeps flying
 * through the gap.
 * <p>
 * Auto speed: anticheats cap elytra speed, and the cap isn't always one number - plugins like
 * AnarchyExploitFixes allow more in old chunks than in new ones, and some scale it with TPS. Instead
 * of a fixed speed the module speeds up while the server takes the movement, and when it answers
 * with a setback (a position packet pulling the player back) it slows down a step, holds there and
 * later tries again. So it flies at whatever the server allows right now.
 * <p>
 * Baritone: its elytra process ({@code #elytra} in the Nether) finds the route, goes around obstacles and picks the landing spot;
 * this module takes off and moves the player along it, so it flies at the speeds set here, with no fireworks.
 */
public class ElytraControl extends Module implements Readiness {
    /** Ticks of the client showing no glide, past the expected round trip, before the server is taken to have stopped it. */
    private static final int LOST_GRACE_TICKS = 10;
    /** Ticks in the air before auto-open fires, so a jump off the ground isn't caught. */
    private static final int AUTO_OPEN_AIR_TICKS = 3;
    private static final int REOPEN_COOLDOWN_TICKS = 10;
    /** Blocks under the player in which the ground guard holds the sink and the elytra open. */
    private static final double GROUND_GUARD_BLOCKS = 3;
    /** Blocks above the ground up to which the player is standing on it. */
    private static final double STANDING_GAP = 0.02;
    /** Blocks per second climbing and sinking start at, before climb-ramp takes them to climb-speed. */
    private static final double GENTLE_CLIMB = 15;
    /** Blocks per tick down at which a glide still resets its fall distance (vanilla: above -0.5). */
    private static final double SAFE_SINK = 0.45;
    private static final int LOG_INTERVAL_TICKS = 200;
    /** Setbacks this many ticks apart or closer count as one burst. */
    private static final int SETBACK_STREAK_TICKS = 60;
    /** Ticks the lowered climb speed holds after a vertical setback. */
    private static final int VERTICAL_SCALE_TICKS = 200;
    /** Ticks past the round trip after our last glide packet before the echoed glide flag is trusted. */
    private static final int ECHO_MARGIN_TICKS = 3;
    /** Blocks per tick from which the packet boost runs: slower than that it gains nothing, and the server's packet budget refills. */
    private static final double BOOST_MIN_SPEED = 1;
    /** Ticks without the packet boost after a setback. */
    private static final int BOOST_HOLD_TICKS = 100;
    /** On a route a durability reset waits for a straight stretch and looks for one this many ticks before it is due. */
    private static final int ROUTE_RESET_EARLY = 5;
    /** Pitch the server is told on Baritone's route. */
    private static final double ROUTE_PITCH = -30;
    private static final ModuleLog LOG = new ModuleLog("elytra-control", "ElytraControl");
    /** Shorter flights get no report: turning the module on and off for a hop would fill the chat. */
    private static final int REPORT_MIN_TICKS = 60 * 20;

    /** Flight numbers for the log, started over every summary. */
    private static final class Stats {
        int ticks, slowdownTicks, groundGuardTicks, wallClamps, resets, resetsSkipped, resetsLate, resyncs, setbacks, hits, boostTicks, boostLost, falseGrounds;
        double speedSum, maxSpeed, maxClampLoss, minClearance = Double.MAX_VALUE;
        float damage;

        void sample(double speed, double clearance) {
            ticks++;
            speedSum += speed;
            maxSpeed = Math.max(maxSpeed, speed);
            if (clearance >= 0) minClearance = Math.min(minClearance, clearance);
        }

        String summary() {
            return String.format(Locale.ROOT, "10s flight | speed avg %.1f max %.1f b/s | slowed %d ticks, min clearance %s | "
                    + "wall clamps %d (max speed cut %.1f b/s) | ground guard %d ticks | durability resets %d, skipped near ground %d, late on a route %d, resyncs %d | "
                    + "setbacks %d | hits %d, %.1f damage | packet boost %d ticks, reset by others %d | false \"on ground\" removed %d",
                ticks == 0 ? 0 : speedSum / ticks, maxSpeed, slowdownTicks,
                minClearance == Double.MAX_VALUE ? "-" : String.format(Locale.ROOT, "%.2f", minClearance),
                wallClamps, maxClampLoss * 20, groundGuardTicks, resets, resetsSkipped, resetsLate, resyncs, setbacks, hits, damage, boostTicks, boostLost, falseGrounds);
        }
    }

    private final SettingGroup sgGeneral = settings.getDefaultGroup();
    private final SettingGroup sgTight = settings.createGroup("Tight Spaces");
    private final SettingGroup sgAutoSpeed = settings.createGroup("Auto Speed");
    private final SettingGroup sgDurability = settings.createGroup("Durability");

    private final Setting<Double> horizontalSpeed = sgGeneral.add(new DoubleSetting.Builder()
        .name("speed")
        .description("Blocks per second when moving. Servers with movement checks may set you back if it's too high.")
        .defaultValue(61.15)
        .decimalPlaces(3)
        .range(1, 200)
        .sliderRange(1, 100)
        .build()
    );

    private final Setting<Double> packetBoost = sgGeneral.add(new DoubleSetting.Builder()
        .name("packet-boost")
        .description("Runs the game this much faster while flying, for more speed than the server allows in one packet: 1.08 is 8% more. Works climbing and sinking too. Off on the ground, while hovering or slow and for a few seconds after a setback. 1 = off. On oldfrog.org 1.08 passes and 1.12 doesn't.")
        .defaultValue(1)
        .decimalPlaces(3)
        .range(1, 2)
        .sliderRange(1, 1.2)
        .build()
    );

    private final Setting<Double> verticalSpeed = sgGeneral.add(new DoubleSetting.Builder()
        .name("climb-speed")
        .description("Blocks per second up (jump) and down (sneak). On oldfrog.org 78 passes, also while flying forward at full speed, and 81 doesn't.")
        .defaultValue(20)
        .range(1, 100)
        .sliderRange(1, 100)
        .build()
    );

    private final Setting<Double> climbRamp = sgGeneral.add(new DoubleSetting.Builder()
        .name("climb-ramp")
        .description("Seconds of holding jump or sneak to get from 15 blocks per second to climb-speed, so a tap still moves you less than a block. 0 = full speed at once.")
        .defaultValue(0.5)
        .decimalPlaces(2)
        .range(0, 3)
        .sliderRange(0, 2)
        .visible(() -> verticalSpeed.get() > GENTLE_CLIMB)
        .build()
    );

    private final Setting<Double> fallSpeed = sgGeneral.add(new DoubleSetting.Builder()
        .name("idle-sink")
        .description("Blocks per second to sink while neither jump nor sneak is held. 0 = hover.")
        .defaultValue(0)
        .range(0, 20)
        .sliderRange(0, 4)
        .build()
    );

    private final Setting<Double> acceleration = sgGeneral.add(new DoubleSetting.Builder()
        .name("acceleration-time")
        .description("Seconds to get from standing still to full speed. 0 = instant.")
        .defaultValue(0.4)
        .range(0, 5)
        .sliderRange(0, 2)
        .build()
    );

    private final Setting<Boolean> pitchControl = sgGeneral.add(new BoolSetting.Builder()
        .name("pitch-control")
        .description("Looking up or down while moving forward climbs or sinks too. Leave off for Area Explorer, which only steers the yaw.")
        .defaultValue(false)
        .build()
    );

    private final Setting<Boolean> baritone = sgGeneral.add(new BoolSetting.Builder()
        .name("baritone")
        .description("Flies the routes of Baritone's #elytra in the Nether: takes off where you stand, follows the route at speed and climb-speed without fireworks, lands at its end. #stop ends it.")
        .defaultValue(true)
        .visible(() -> BaritoneUtils.IS_AVAILABLE)
        .build()
    );

    private final Setting<Boolean> autoOpen = sgGeneral.add(new BoolSetting.Builder()
        .name("auto-open")
        .description("Opens the elytra by itself when you're falling - jump off something and it takes over.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> chestplateSwap = sgGeneral.add(new BoolSetting.Builder()
        .name("chestplate-swap")
        .description("Puts on an elytra from your inventory when turned on, and your best chestplate when turned off - in the air once you've landed.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> wallGuard = sgTight.add(new BoolSetting.Builder()
        .name("wall-guard")
        .description("Shortens each step so you never run into a block: you slide along walls instead of hitting them. "
            + "Hitting a wall while gliding hurts by (speed lost in blocks per tick x 10 - 3).")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> obstacleSlowdown = sgTight.add(new BoolSetting.Builder()
        .name("obstacle-slowdown")
        .description("Slows down when a block is ahead in the flight direction, enough to stop in time.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Double> lookAhead = sgTight.add(new DoubleSetting.Builder()
        .name("look-ahead")
        .description("Seconds of flight that must stay clear ahead; the speed drops so that a block ahead is at least this far away. Higher = slower and safer in tunnels.")
        .defaultValue(0.5)
        .decimalPlaces(2)
        .range(0.1, 3)
        .sliderRange(0.1, 1.5)
        .visible(obstacleSlowdown::get)
        .build()
    );

    private final Setting<Double> tightSpeed = sgTight.add(new DoubleSetting.Builder()
        .name("min-speed")
        .description("Blocks per second the slowdown never goes below. Up to 6 a wall hit can't hurt.")
        .defaultValue(6)
        .range(1, 40)
        .sliderRange(1, 20)
        .visible(obstacleSlowdown::get)
        .build()
    );

    private final Setting<Boolean> groundGuard = sgTight.add(new BoolSetting.Builder()
        .name("ground-guard")
        .description("Near the ground sinks at most 9 b/s and keeps the elytra open, so no fall distance builds up for the landing.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> setbackRecovery = sgTight.add(new BoolSetting.Builder()
        .name("setback-recovery")
        .description("After the server pulls you back, hovers for setback-pause and climbs slower for 10 seconds. Off = the keys keep "
            + "working right away. Always on while Area Explorer is flying, where a burst of setbacks could end in a kick.")
        .defaultValue(false)
        .build()
    );

    private final Setting<Integer> setbackPause = sgTight.add(new IntSetting.Builder()
        .name("setback-pause")
        .description("Ticks to hover still after the server pulls you back, then speed up again from zero. Flying on at once draws "
            + "more setbacks, and anticheats kick after a burst of them. Doubles for each further setback within 3 seconds.")
        .defaultValue(10)
        .range(0, 60)
        .sliderRange(0, 40)
        .visible(setbackRecovery::get)
        .build()
    );

    private final Setting<Boolean> logging = sgTight.add(new BoolSetting.Builder()
        .name("logging")
        .description("Writes onfocus/logs/elytra-control.log: a summary every 10 seconds of flight and every hit taken with speed, clearance and glide state.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> autoSpeed = sgAutoSpeed.add(new BoolSetting.Builder()
        .name("auto-speed")
        .description("Starts at speed and keeps speeding up while the server accepts it; a setback slows it down a step. Finds the anticheat's limit by itself.")
        .defaultValue(false)
        .build()
    );

    private final Setting<Double> maxSpeed = sgAutoSpeed.add(new DoubleSetting.Builder()
        .name("max-speed")
        .description("Blocks per second auto speed never goes above.")
        .defaultValue(150)
        .range(1, 300)
        .sliderRange(20, 200)
        .visible(autoSpeed::get)
        .build()
    );

    private final Setting<Double> rampRate = sgAutoSpeed.add(new DoubleSetting.Builder()
        .name("ramp")
        .description("Blocks per second added every second of flight without a setback.")
        .defaultValue(2)
        .range(0.1, 20)
        .sliderRange(0.5, 10)
        .visible(autoSpeed::get)
        .build()
    );

    private final Setting<Double> backOff = sgAutoSpeed.add(new DoubleSetting.Builder()
        .name("back-off")
        .description("Blocks per second taken off the speed at each setback.")
        .defaultValue(4)
        .range(0.5, 50)
        .sliderRange(1, 20)
        .visible(autoSpeed::get)
        .build()
    );

    private final Setting<Integer> probeDelay = sgAutoSpeed.add(new IntSetting.Builder()
        .name("probe-delay")
        .description("Seconds to hold below the last setback speed before trying faster again - the limit may be higher further on (old chunks, better TPS). Doubles, up to 16 times, while setbacks keep coming at the same speed.")
        .defaultValue(20)
        .range(1, 600)
        .sliderRange(5, 120)
        .visible(autoSpeed::get)
        .build()
    );

    private final Setting<Boolean> durabilitySaver = sgDurability.add(new BoolSetting.Builder()
        .name("durability-saver")
        .description("Closes and reopens the elytra on the server every few ticks, before it counts a full second of gliding - which is when it takes durability. Works on vanilla/Paper servers; strict anticheats may not like it.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Integer> resetInterval = sgDurability.add(new IntSetting.Builder()
        .name("reset-interval")
        .description("Ticks of gliding between resets. Durability is taken at 20, so lower leaves more room for lag.")
        .defaultValue(10)
        .range(2, 18)
        .sliderRange(2, 18)
        .visible(durabilitySaver::get)
        .build()
    );

    private final Setting<Integer> closedTicks = sgDurability.add(new IntSetting.Builder()
        .name("closed-ticks")
        .description("Ticks the elytra stays closed on the server. Raise it if durability still drops - packets sent in a lag burst land in the same server tick and the reset doesn't count.")
        .defaultValue(2)
        .range(1, 6)
        .sliderRange(1, 6)
        .visible(durabilitySaver::get)
        .build()
    );

    private final Setting<Double> closedSpeed = sgDurability.add(new DoubleSetting.Builder()
        .name("closed-speed")
        .description("Blocks per second at most while the elytra is closed on the server. Anticheats allow less without a glide than with one: on oldfrog.org 78.3 passes with a glide, and only with this at about 45. Only slows down those ticks, so the flight stays faster than this.")
        .defaultValue(45)
        .range(1, 300)
        .sliderRange(20, 100)
        .visible(durabilitySaver::get)
        .build()
    );

    private final Setting<Boolean> report = sgDurability.add(new BoolSetting.Builder()
        .name("report")
        .description("When turned off after at least a minute of flight, says how long you flew and how much durability that took.")
        .defaultValue(true)
        .build()
    );

    /** Whether the server has the player gliding, as far as the packets we sent say. */
    private boolean serverGliding;
    /** Ticks since the glide was (re)opened: our copy of the server's count. */
    private int glideTicks;
    /** Ticks the elytra has been closed for a reset, 0 when not resetting. */
    private int closedFor;
    private int noGlideTicks, airTicks, reopenCooldown;
    /** Ticks since we last sent START_FALL_FLYING: once past the round trip, the glide flag the server echoed back is settled. */
    private int sinceSent = 1000;
    /** When we last sent it, kept while the module is off, and whether the packet going out now is ours. */
    private long lastSentMs;
    private boolean sendingOwn;
    private double velX, velZ;
    /** Auto speed: the speed now, the last speed that drew a setback (0 = none yet), and ticks left holding below it. */
    private double autoSpeedNow, ceiling;
    private int holdTicks, setbacks;
    /** Setbacks in a row at the same limit; each one doubles the hold, so a known limit isn't hit every probe-delay. */
    private int sameCeiling;
    /** Vertical speed set last tick, blocks per tick. */
    private double velY;
    /** Ticks jump or sneak has been held, and which way: 1 up, -1 down, 0 neither. */
    private int climbTicks, climbWay;
    private boolean explorerClimb;
    private int explorerJumpCooldown;

    // Report
    private int flightTicks, durabilityLost, lastDamage = -1;

    // Tight spaces and log
    private boolean groundNear;
    /** Blocks clear ahead found by the last slowdown check, -1 when not checked. */
    private double clearance = -1;
    private Stats stats = new Stats();
    private float lastHealth = -1;
    private int logTicks;
    /** Ticks left hovering after a setback; setbacks close together (within the streak window) lengthen it. */
    private int pauseTicks, setbackStreak;
    private long lastSetbackTick = -1000, moduleTicks;
    /** After a setback while climbing or sinking: share of climb-speed allowed, and ticks until it's lifted. */
    private double verticalScale = 1;
    private int verticalScaleTicks;
    /** The packet boost set on Meteor's timer now, 1 when we have none there. */
    private double boost = Timer.OFF;

    private final ChestSwap chestSwap = new ChestSwap(() -> warning("No working elytra to put on."));

    /** Flies Baritone's elytra route. */
    private final RouteFollower follower = new RouteFollower();
    private int routeWaitTicks;
    private String routeWaitedFor;
    private double routeYaw;

    public ElytraControl() {
        super(OnFocusAddon.TRAVEL, "elytra-control", "Elytra flight like RusherHack's Control mode - set speed, no fireworks - that can avoid wearing the elytra down.");
    }

    /** Whether Baritone's elytra routes are flown by this module now, and so need no fireworks and no ledge to jump from. */
    public static boolean takesBaritoneRoutes() {
        ElytraControl module = Modules.get() == null ? null : Modules.get().get(ElytraControl.class);
        return module != null && module.isActive() && module.baritone.get();
    }

    /** Whether it's in the air on such a route, also when a durability reset has the elytra closed. */
    public static boolean fliesForBaritone() {
        return takesBaritoneRoutes() && Modules.get().get(ElytraControl.class).flying();
    }

    /** Whether Baritone's elytra process is in control and this module is to do the flying. */
    private boolean onRoute() {
        return baritone.get() && BaritoneUtils.IS_AVAILABLE && mc.world.getRegistryKey() == World.NETHER && BaritoneFlight.inControl();
    }

    /** Whether flying on into the same thing would end in a kick, as nobody is at the keys. */
    private boolean unattended() {
        return Modules.get().get(AreaExplorer.class).isActive() || onRoute();
    }

    /** Next step of Baritone's route. */
    private Vec3d routeStep() {
        if (closedFor > 0) {
            velY = 0;
            Vec3d step = closedStep();
            return follower.free(step) ? step : Vec3d.ZERO;
        }
        double flat = speed() / 20, rise = verticalSpeed.get() * verticalScale / 20;
        // Speeds up in acceleration-time, slows down at once
        if (acceleration.get() > 0) flat = Math.min(flat, Math.hypot(velX, velZ) + flat / (acceleration.get() * 20));
        rise = whileOpen(rise);
        List<BlockPos> path = BaritoneFlight.path();
        Vec3d step = BaritoneFlight.landing() && !path.isEmpty()
            ? follower.land(path.getLast(), flat, rise, Math.min(rise, SAFE_SINK), GROUND_GUARD_BLOCKS)
            : follower.step(path, flat, rise);
        if (follower.waits != null) {
            routeWaitedFor = follower.waits;
            routeWaitTicks++;
        } else {
            if (routeWaitTicks >= 5 && logging.get()) LOG.info("Baritone's route: waited " + routeWaitTicks + " ticks, " + routeWaitedFor + " | " + flightState());
            routeWaitTicks = 0;
        }
        velX = step.x;
        velZ = step.z;
        velY = step.y;
        return step;
    }

    /** Whether flying with this module costs no elytra durability. */
    public boolean savesDurability() {
        return isActive() && durabilitySaver.get();
    }

    /**
     * The two jump actions used to take off: jump on the ground, then open the elytra as soon as
     * the player is airborne. Keep the second action in this controller so auto-open and the
     * durability reset share its glide state and can't send a second start packet on the same tick.
     */
    boolean takeOffForExplorer(boolean climb) {
        explorerClimb = climb;
        if (explorerJumpCooldown > 0) explorerJumpCooldown--;
        boolean grounded = mc.player.isOnGround();
        if (!grounded && (flying() || mc.player.isGliding())) return true;
        if (!canTakeOffHere()
            || !LivingEntity.canGlideWith(mc.player.getEquippedStack(EquipmentSlot.CHEST), EquipmentSlot.CHEST)) return false;
        if (grounded) {
            if (explorerJumpCooldown == 0) {
                serverGliding = false;
                closedFor = 0;
                reopenCooldown = 0;
                mc.player.jump();
                explorerJumpCooldown = 8;
            }
            return false;
        }
        if (reopenCooldown > 0) return false;
        open();
        return true;
    }

    /** Back on the server with a new player: what was known of the last one's glide no longer holds. */
    void rejoinedForExplorer() {
        serverGliding = mc.player.isGliding();
        glideTicks = closedFor = noGlideTicks = airTicks = reopenCooldown = 0;
        velX = velY = velZ = 0;
    }

    void stopExplorerClimb() {
        if (explorerClimb) climb(0);
        explorerClimb = false;
        explorerJumpCooldown = 0;
    }

    @Override
    public List<Check> readiness() {
        ItemStack chest = mc.player.getEquippedStack(EquipmentSlot.CHEST);
        boolean worn = LivingEntity.canGlideWith(chest, EquipmentSlot.CHEST);
        int left = chest.getMaxDamage() - chest.getDamage();
        return List.of(
            worn && left <= 60 ? new Check(Level.WARNING, "The elytra is nearly worn out: " + left + " durability left")
                : !worn && chestplateSwap.get() && ChestSwap.hasElytra() ? new Check(Level.OK, "Elytra in the inventory, goes on by itself")
                : Check.need(worn, "Elytra on, " + left + " durability left", "No working elytra on"),
            Check.better(durabilitySaver.get(), "Durability saver on: flying wears nothing", "Durability saver off: flying wears the elytra"));
    }

    @Override
    public void onActivate() {
        if (chestplateSwap.get()) chestSwap.wantElytra();
        else chestSwap.forget();
        serverGliding = mc.player != null && mc.player.isGliding();
        glideTicks = closedFor = noGlideTicks = airTicks = reopenCooldown = 0;
        sinceSent = 1000;
        velX = velZ = 0;
        if (mc.player != null) {
            // Switched off and on again quickly: the glide flag is still catching up, and a start sent on it would close the elytra
            if (System.currentTimeMillis() - lastSentMs < 1000) reopenCooldown = roundTripTicks() + ECHO_MARGIN_TICKS;
            Vec3d v = mc.player.getVelocity();
            velX = v.x;
            velZ = v.z;
        }
        flightTicks = durabilityLost = 0;
        lastDamage = -1;
        autoSpeedNow = horizontalSpeed.get();
        ceiling = 0;
        holdTicks = setbacks = sameCeiling = 0;
        velY = 0;
        follower.reset();
        routeWaitTicks = 0;
        stats = new Stats();
        logTicks = 0;
        pauseTicks = setbackStreak = verticalScaleTicks = 0;
        verticalScale = 1;
        lastSetbackTick = -1000;
        lastHealth = mc.player != null ? mc.player.getHealth() : -1;
        if (logging.get()) LOG.info(String.format(Locale.ROOT,
            "Started | speed %.3f climb %.1f sink %.1f accel %.2fs | wall-guard %s slowdown %s look-ahead %.2fs min-speed %.1f ground-guard %s | "
                + "auto-speed %s | durability-saver %s every %d ticks, closed %d",
            horizontalSpeed.get(), verticalSpeed.get(), fallSpeed.get(), acceleration.get(), wallGuard.get(), obstacleSlowdown.get(),
            lookAhead.get(), tightSpeed.get(), groundGuard.get(), autoSpeed.get(), durabilitySaver.get(), resetInterval.get(), closedTicks.get()));
    }

    /** A summary every 10 seconds of flight, and the health lost since the last tick. */
    private void tickLog() {
        if (!logging.get()) return;
        if (++logTicks >= LOG_INTERVAL_TICKS) {
            LOG.info(stats.summary());
            stats = new Stats();
            logTicks = 0;
        }
    }

    private void trackHealth() {
        float health = mc.player.getHealth();
        if (logging.get() && lastHealth >= 0 && health < lastHealth - 0.01f && (flying() || mc.player.isGliding())) {
            float lost = lastHealth - health;
            stats.damage += lost;
            LOG.warn(String.format(Locale.ROOT, "Lost %.1f health (%.1f left) | %s", lost, health, flightState()));
        }
        lastHealth = health;
    }

    /** What the flight looked like this tick, for a hit in the log. */
    private String flightState() {
        Vec3d pos = mc.player.getPos();
        return String.format(Locale.ROOT, "speed %.1f b/s (target %.1f) vertical %.1f b/s | clearance ahead %s | ground near %s | "
                + "wall contact %s | fall distance %.1f | server glide %s, closed %d, client gliding %s | pos %.1f %.1f %.1f",
            Math.hypot(velX, velZ) * 20, speed(), velY * 20, clearance < 0 ? "-" : String.format(Locale.ROOT, "%.2f", clearance),
            groundNear, mc.player.horizontalCollision, mc.player.fallDistance, serverGliding, closedFor, mc.player.isGliding(),
            pos.x, pos.y, pos.z);
    }

    @Override
    public void onDeactivate() {
        // Also when leaving the server: joining again with the module still on asks for the elytra instead
        if (chestplateSwap.get()) chestSwap.wantChestplate();
        else chestSwap.forget();
        stopExplorerClimb();
        setBoost(Timer.OFF);
        // Switched off in the gap of a durability reset: don't leave the elytra closed on the server
        if (closedFor > 0 && mc.player != null && mc.world != null && canGlideHere()
            && LivingEntity.canGlideWith(mc.player.getEquippedStack(EquipmentSlot.CHEST), EquipmentSlot.CHEST)) open();
        if (!report.get() || flightTicks < REPORT_MIN_TICKS) return;
        int seconds = flightTicks / 20;
        info("Flew (highlight)%dm %02ds(default), elytra lost (highlight)%d(default) durability (without the saver: about %d).",
            seconds / 60, seconds % 60, durabilityLost, seconds);
        if (autoSpeed.get()) info("Setbacks: (highlight)%d(default), last one at (highlight)%.0f(default) b/s.", setbacks, ceiling);
    }

    @Override
    public String getInfoString() {
        if (mc.player == null || !flying()) return null;
        String speed = "%.0f b/s".formatted(Math.hypot(velX, velZ) * 20 * boost);
        return autoSpeed.get() && ceiling > 0 ? speed + " (limit ~%.0f)".formatted(ceiling) : speed;
    }

    /** Whether the packet boost should run now: only in fast flight, and not right after a setback. */
    private double wantedBoost() {
        boolean fast = mc.player != null && mc.world != null && flying() && pauseTicks == 0 && Math.max(Math.hypot(velX, velZ), Math.abs(velY)) >= BOOST_MIN_SPEED;
        return fast && moduleTicks - lastSetbackTick > BOOST_HOLD_TICKS ? packetBoost.get() : Timer.OFF;
    }

    /** How much faster than normal the packet boost runs the game now, 1 when it does not. */
    public double boost() {
        return boost;
    }

    /** Set again every tick, as other modules put Meteor's timer back to 1. With no boost of ours it's left to them. */
    private void setBoost(double to) {
        if (boost == to && to == Timer.OFF) return;
        Timer timer = Modules.get().get(Timer.class);
        if (boost != Timer.OFF && timer.getMultiplier() != boost) stats.boostLost++;
        boost = to;
        timer.setOverride(to);
    }

    /** At the end of the tick, after the other modules: the game reads the timer before the next one. */
    @EventHandler(priority = EventPriority.LOWEST)
    private void onTickEnd(TickEvent.Post event) {
        setBoost(wantedBoost());
        if (boost != Timer.OFF) stats.boostTicks++;
    }

    /** Whether this module is moving the player: gliding, or in the gap of a durability reset. */
    private boolean flying() {
        return serverGliding || closedFor > 0;
    }

    @EventHandler
    private void onTick(TickEvent.Pre event) {
        if (mc.player == null || mc.world == null) return;
        moduleTicks++;
        if (sinceSent < 1000) sinceSent++;
        if (pauseTicks > 0) pauseTicks--;
        if (verticalScaleTicks > 0 && --verticalScaleTicks == 0) verticalScale = 1;
        trackDurability();
        trackHealth();

        ItemStack chest = mc.player.getEquippedStack(EquipmentSlot.CHEST);
        if (!LivingEntity.canGlideWith(chest, EquipmentSlot.CHEST) || !canGlideHere()) {
            // Landed, in water, elytra gone or broken: the server stops the glide itself
            velY = 0;
            climb(0);
            takeOffForRoute();
            serverGliding = false;
            closedFor = 0;
            airTicks = 0;
            return;
        }
        airTicks++;
        if (reopenCooldown > 0) reopenCooldown--;
        if (!flying() && takeOffForRoute()) return;

        if (closedFor > 0) {
            if (++closedFor > closedTicks.get()) open();
            return;
        }

        if (!serverGliding) {
            if (mc.player.isGliding()) {
                // Opened some other way - the vanilla jump press, Elytra Keeper
                serverGliding = true;
                glideTicks = 0;
            } else if (autoOpen.get() && reopenCooldown == 0 && airTicks >= AUTO_OPEN_AIR_TICKS && mc.player.getVelocity().y < 0) {
                open();
            }
            return;
        }

        flightTicks++;
        // The server's glide flag comes back to the client; if it says "not gliding" well after any reset of ours, it stopped us
        if (mc.player.isGliding()) noGlideTicks = 0;
        else {
            noGlideTicks++;
            // Every START_FALL_FLYING flips the server's glide. Once the server drops it by itself (a setback, a refused start)
            // the durability resets run backwards: the "close" opens it and the "open" closes it. The server then sees flight
            // without a glide most of the time and keeps setting us back, and the short glide in each gap keeps the echoed flag
            // flickering, so the lost check below never fires. The flag still saying "not gliding" well after our last packet
            // means the server isn't gliding: open it again right away.
            if (sinceSent > roundTripTicks() + ECHO_MARGIN_TICKS && reopenCooldown == 0) {
                stats.resyncs++;
                if (logging.get()) LOG.info("Server isn't gliding - reopening | " + flightState());
                open();
                return;
            }
            if (noGlideTicks > LOST_GRACE_TICKS + roundTripTicks()) {
                serverGliding = false;
                OnFocusAddon.LOG.info("[ElytraControl] Server stopped the glide");
                return;
            }
        }

        // Not near the ground: with the elytra closed the server counts fall distance, and a landing in the gap is a fall
        boolean route = onRoute();
        if (durabilitySaver.get() && ++glideTicks >= resetInterval.get() - (route ? ROUTE_RESET_EARLY : 0)) {
            if (groundNear) {
                if (glideTicks >= resetInterval.get()) stats.resetsSkipped++;
            }
            // Turning with the elytra closed gets us set back: wait for a straight stretch, a point of durability costs less
            else if (route && !straightAhead()) {
                if (glideTicks == resetInterval.get()) stats.resetsLate++;
            }
            // Not seen gliding: a "close" could open it instead. Wait for the flag to settle, or for the reopen above
            else if (mc.player.isGliding()) {
                close();
                stats.resets++;
            }
        }
        tickAutoSpeed();
        tickLog();
    }

    /** Whether a reset fits in here: its way on is free without a turn, and the route goes there too unless it's overdue. */
    private boolean straightAhead() {
        Vec3d way = closedStep().multiply(closedTicks.get() + 1);
        return follower.free(way) && follower.seesFrom(way) && (glideTicks >= resetInterval.get() || follower.headsAlong(way));
    }

    /** The step while the elytra is closed on a route: straight on and level, no faster than closed-speed. */
    private Vec3d closedStep() {
        double flown = Math.hypot(velX, velZ);
        return flown < 1.0E-4 ? Vec3d.ZERO : new Vec3d(velX, 0, velZ).multiply(Math.min(1, closedSpeed.get() / 20 / flown));
    }

    /** Baritone has a route and we aren't in the air: jump and open. Not once it's landing. */
    private boolean takeOffForRoute() {
        if (!onRoute() || BaritoneFlight.landing() || BaritoneFlight.path().isEmpty()) return false;
        takeOffForExplorer(false);
        return true;
    }

    /** Speeds up a little each tick of flying at full speed, unless holding after a setback. */
    private void tickAutoSpeed() {
        if (!autoSpeed.get()) return;
        if (holdTicks > 0) {
            holdTicks--;
            return;
        }
        // Only while actually going that fast, or standing still would wind it up with nothing tested
        if (Math.hypot(velX, velZ) * 20 < autoSpeedNow - 1) return;
        autoSpeedNow = Math.min(maxSpeed.get(), autoSpeedNow + rampRate.get() / 20);
    }

    /** Blocks per second this module flies at. */
    private double speed() {
        return autoSpeed.get() ? autoSpeedNow : horizontalSpeed.get();
    }

    /** A position packet while flying is the anticheat pulling us back. Comes on the network thread. */
    @EventHandler
    private void onPacket(PacketEvent.Receive event) {
        if (event.packet instanceof PlayerPositionLookS2CPacket) mc.execute(this::onSetback);
        else if (event.packet instanceof EntityDamageS2CPacket hit) mc.execute(() -> onHit(hit));
        else if (event.packet instanceof DisconnectS2CPacket kick && logging.get()) {
            String reason = kick.reason().getString();
            mc.execute(() -> LOG.warn(String.format(Locale.ROOT, "Kicked: \"%s\" | setbacks in the last 3 s: %d, %s",
                reason, moduleTicks - lastSetbackTick <= SETBACK_STREAK_TICKS ? setbackStreak + 1 : 0,
                mc.player != null ? flightState() : "no player")));
        }
    }

    /**
     * The game sends its own START_FALL_FLYING when jump is pressed while the glide flag is down, which it is for a moment at
     * every durability reset. That flips the server's glide out of step with ours: we then fly with the elytra closed there and
     * get set back. While flying only our own packets go out; otherwise the game's one opens the glide and we take over from it.
     */
    @EventHandler
    private void onSendPacket(PacketEvent.Send event) {
        if (sendingOwn || mc.player == null || !(event.packet instanceof ClientCommandC2SPacket command)
            || command.getMode() != ClientCommandC2SPacket.Mode.START_FALL_FLYING) return;
        if (flying()) {
            event.cancel();
            return;
        }
        sinceSent = 0;
        lastSentMs = System.currentTimeMillis();
        serverGliding = true;
        glideTicks = noGlideTicks = 0;
        reopenCooldown = REOPEN_COOLDOWN_TICKS;
    }

    /**
     * No Fall modules (Meteor's, No Fall+) say "on the ground" in mid-air when a block below comes close. The server closes the
     * elytra at that, then refuses the speed and sets us back to that very spot. While flying only a real landing is reported.
     */
    @EventHandler(priority = EventPriority.LOWEST)
    private void onSendMove(PacketEvent.Send event) {
        if (!(event.packet instanceof PlayerMoveC2SPacket move) || mc.player == null || !move.isOnGround()
            || mc.player.isOnGround() || !flying()) return;
        ((PlayerMoveC2SPacketAccessor) move).setOnGround(false);
        stats.falseGrounds++;
    }

    /** The server says what hurt us: a wall (fly_into_wall), a fall, something else. */
    private void onHit(EntityDamageS2CPacket hit) {
        if (!logging.get() || mc.player == null || hit.entityId() != mc.player.getId()) return;
        if (!flying() && !mc.player.isGliding()) return;
        stats.hits++;
        String type = hit.sourceType().getKey().map(key -> key.getValue().getPath()).orElse("unknown");
        LOG.warn("Hit by " + type + " | " + flightState());
    }

    private void onSetback() {
        if (mc.player == null || !flying()) return;
        setbacks++;
        stats.setbacks++;
        double was = Math.hypot(velX, velZ) * 20;
        // Below full speed the horizontal speed isn't what was refused: climbing or sinking too fast is checked on its own
        boolean horizontal = was >= speed() - 1;
        String setback = String.format(Locale.ROOT, "Setback at %.1f b/s (target %.1f), vertical %.1f b/s, y %.1f%s",
            was, speed(), velY * 20, mc.player.getY(), horizontal ? "" : " - not at full speed, kept");
        // Hover a moment and start again from zero: flying straight on draws the next setback, and a burst gets a kick.
        // Setbacks close together double the pause each time.
        setbackStreak = moduleTicks - lastSetbackTick <= SETBACK_STREAK_TICKS ? Math.min(setbackStreak + 1, 3) : 0;
        lastSetbackTick = moduleTicks;
        boolean recover = setbackRecovery.get() || unattended();
        pauseTicks = recover ? setbackPause.get() << setbackStreak : 0;
        velX = velZ = 0;
        // Refused while climbing or sinking, not at full horizontal speed: the vertical speed is what's too high here
        if (recover && !horizontal && Math.abs(velY) > 0.05) {
            verticalScale = Math.max(0.2, verticalScale * 0.7);
            verticalScaleTicks = VERTICAL_SCALE_TICKS;
        }
        setback += String.format(Locale.ROOT, " | pause %d ticks (streak %d), climb x%.2f", pauseTicks, setbackStreak, verticalScale);
        if (logging.get()) LOG.info(setback);
        else OnFocusAddon.LOG.info("[ElytraControl] {}", setback);
        if (!autoSpeed.get() || !horizontal) return;
        sameCeiling = ceiling > 0 && Math.abs(autoSpeedNow - ceiling) < backOff.get() ? Math.min(sameCeiling + 1, 4) : 0;
        ceiling = autoSpeedNow;
        autoSpeedNow = Math.max(1, autoSpeedNow - backOff.get());
        holdTicks = probeDelay.get() * 20 << sameCeiling;
        // Carry on from the new speed rather than the one that was refused
        if (was > autoSpeedNow) {
            velX *= autoSpeedNow / was;
            velZ *= autoSpeedNow / was;
        }
    }

    /** Asks the server to stop the glide: START_FALL_FLYING while gliding does that. */
    private void close() {
        sendFallFlying();
        serverGliding = false;
        closedFor = 1;
    }

    private void open() {
        sendFallFlying();
        mc.player.startGliding();
        serverGliding = true;
        closedFor = 0;
        glideTicks = 0;
        reopenCooldown = REOPEN_COOLDOWN_TICKS;
    }

    private void sendFallFlying() {
        sinceSent = 0;
        lastSentMs = System.currentTimeMillis();
        sendingOwn = true;
        try {
            mc.player.networkHandler.sendPacket(new ClientCommandC2SPacket(mc.player, ClientCommandC2SPacket.Mode.START_FALL_FLYING));
        } finally {
            sendingOwn = false;
        }
    }

    /**
     * What the server's canGlide / checkGliding need besides the elytra. Standing counts as ground even with the flag down, as
     * it is for the first ticks after joining: opening there would hover at the block's top with no glide on the server, and
     * the first climb from it gets a kick.
     */
    private boolean canGlideHere() {
        return !mc.player.isOnGround() && !groundBelow(STANDING_GAP) && canTakeOffHere();
    }

    private boolean canTakeOffHere() {
        return !mc.player.hasVehicle() && !mc.player.isTouchingWater()
            && !mc.player.hasStatusEffect(StatusEffects.LEVITATION) && !mc.player.getAbilities().flying;
    }

    /** Ticks for the glide flag to get to the server and back. */
    private int roundTripTicks() {
        PlayerListEntry entry = mc.getNetworkHandler() != null ? mc.getNetworkHandler().getPlayerListEntry(mc.player.getUuid()) : null;
        return entry == null ? 0 : MathHelper.ceil(entry.getLatency() / 50.0) + closedTicks.get();
    }

    private void trackDurability() {
        ItemStack chest = mc.player.getEquippedStack(EquipmentSlot.CHEST);
        int damage = chest.contains(DataComponentTypes.GLIDER) ? chest.getDamage() : -1;
        // A small rise on the same elytra is wear; anything else is a swap
        if (lastDamage >= 0 && damage > lastDamage && damage - lastDamage <= 3) durabilityLost += damage - lastDamage;
        lastDamage = damage;
    }

    /**
     * No climbing or sinking in the gap of a durability reset: the server has the elytra closed there, and going up without one
     * gets a setback at every reset (oldfrog.org, at any climb speed), going down one now and then. The first closed tick still
     * passes, hovering and flying level always do.
     */
    private double whileOpen(double y) {
        return closedFor > 1 ? 0 : y;
    }

    @EventHandler
    private void onPlayerMove(PlayerMoveEvent event) {
        if (mc.player == null || !flying()) return;

        if (pauseTicks > 0) {
            // After a setback: stand still in the air until the pause is over
            velX = velZ = velY = 0;
            climb(0);
            ((IVec3d) event.movement).meteor$set(0, 0, 0);
            mc.player.setVelocity(0, 0, 0);
            return;
        }

        if (explorerClimb) {
            velX = velZ = 0;
            velY = whileOpen(climb(1));
            ((IVec3d) event.movement).meteor$set(0, velY, 0);
            mc.player.setVelocity(0, velY, 0);
            return;
        }

        if (onRoute()) {
            climb(0);
            Vec3d step = routeStep();
            groundNear = groundBelow(GROUND_GUARD_BLOCKS);
            ((IVec3d) event.movement).meteor$set(step.x, step.y, step.z);
            mc.player.setVelocity(step);
            // The server sees the player look where they fly, the camera stays free. Looking up, as it glides along on its own
            // from the look and the last speed: looking level that builds up to 30 b/s, and stopping short of a wall hurts as if
            // we had flown into it.
            if (step.horizontalLength() > 0.01) routeYaw = Math.toDegrees(Math.atan2(-step.x, step.z));
            Rotations.rotate(routeYaw, ROUTE_PITCH, -50);
            clearance = -1;
            stats.sample(Math.hypot(velX, velZ) * 20, -1);
            return;
        }

        double yaw = Math.toRadians(mc.player.getYaw());
        // Minecraft's yaw: 0 faces +Z, 90 faces -X
        double fx = -Math.sin(yaw), fz = Math.cos(yaw);
        double forward = key(mc.options.forwardKey.isPressed()) - key(mc.options.backKey.isPressed());
        double strafe = key(mc.options.leftKey.isPressed()) - key(mc.options.rightKey.isPressed());
        double dx = fx * forward + fz * strafe, dz = fz * forward - fx * strafe;
        double len = Math.hypot(dx, dz);

        // Settings are in blocks per second, movement is per tick
        double speed = speed() / 20, sink = fallSpeed.get() / 20;
        double y;
        if (mc.options.jumpKey.isPressed()) y = climb(1);
        else if (mc.options.sneakKey.isPressed()) y = climb(-1);
        else {
            climb(0);
            y = -sink;
        }

        if (pitchControl.get() && forward > 0 && y == -sink) {
            double pitch = Math.toRadians(mc.player.getPitch());
            y = -Math.sin(pitch) * speed;
            speed *= Math.cos(pitch);
        }

        y = whileOpen(y);

        // Ground guard: faster than 0.5 blocks a tick down, a glide keeps its fall distance (vanilla resets it only above
        // that), and it lands as a fall. Near the ground sink slower, so the landing is soft.
        // A fast sink covers more than the guarded blocks in one tick, so its step ends where they begin.
        if (groundGuard.get()) {
            double gap = groundGap(GROUND_GUARD_BLOCKS + Math.max(0, -y));
            groundNear = gap < GROUND_GUARD_BLOCKS;
            double most = Math.max(SAFE_SINK, gap - GROUND_GUARD_BLOCKS);
            if (y < -most) {
                y = -most;
                stats.groundGuardTicks++;
            }
        } else groundNear = false;

        // Obstacle slowdown: keep look-ahead seconds of flight clear ahead, so a block ahead is never reached at speed.
        clearance = -1;
        boolean slowed = false;
        if (obstacleSlowdown.get() && len > 0 && speed > tightSpeed.get() / 20) {
            double aheadTicks = lookAhead.get() * 20;
            clearance = clearanceAhead(dx / len, dz / len, speed * aheadTicks);
            double allowed = Math.max(tightSpeed.get() / 20, clearance / aheadTicks);
            if (allowed < speed) {
                speed = allowed;
                slowed = true;
                stats.slowdownTicks++;
            }
        }

        // Wither Aura on: hover beside a wither flown at rather than shoot past it
        if (len > 0) {
            double limit = Modules.get().get(WitherAura.class).flightLimit(dx / len, dz / len);
            if (limit < speed) {
                speed = limit;
                slowed = true;
            }
        }

        double targetX = len > 0 ? dx / len * speed : 0, targetZ = len > 0 ? dz / len * speed : 0;
        // Full speed reached in acceleration-time seconds
        double step = acceleration.get() > 0 ? speed() / 20 / (acceleration.get() * 20) : 0;
        if (step <= 0) {
            velX = targetX;
            velZ = targetZ;
        } else {
            double ex = targetX - velX, ez = targetZ - velZ, e = Math.hypot(ex, ez);
            if (e <= step) {
                velX = targetX;
                velZ = targetZ;
            } else {
                velX += ex / e * step;
                velZ += ez / e * step;
            }
        }

        // Braking never waits for the acceleration time: slowing down for a wall must happen now
        double now = Math.hypot(velX, velZ), cap = Math.hypot(targetX, targetZ);
        if (slowed && now > cap) {
            velX *= cap / now;
            velZ *= cap / now;
        }

        // Wall guard: move only as far as the blocks let us. The step then needs no shortening by the game, so it isn't
        // a collision: no wall hit for the server to hurt us for, and the part along the wall carries on as a slide.
        if (wallGuard.get() && (velX != 0 || velZ != 0)) {
            Vec3d wanted = new Vec3d(velX, y, velZ);
            Vec3d allowed = Entity.adjustMovementForCollisions(mc.player, wanted, mc.player.getBoundingBox(), mc.world, List.of());
            if (Math.abs(allowed.x - velX) > 1.0E-4 || Math.abs(allowed.z - velZ) > 1.0E-4) {
                stats.wallClamps++;
                double lost = Math.hypot(velX, velZ) - Math.hypot(allowed.x, allowed.z);
                stats.maxClampLoss = Math.max(stats.maxClampLoss, lost);
                velX = allowed.x;
                velZ = allowed.z;
            }
        }

        // Shorter steps while the server has the elytra closed; the speed flown at otherwise stays as it is
        double flown = Math.hypot(velX, velZ), share = closedFor > 0 && flown > closedSpeed.get() / 20 ? closedSpeed.get() / 20 / flown : 1;
        ((IVec3d) event.movement).meteor$set(velX * share, y, velZ * share);
        mc.player.setVelocity(velX * share, y, velZ * share);
        velY = y;
        stats.sample(Math.hypot(velX, velZ) * 20, clearance);
    }

    /** Blocks per tick to climb (way 1) or sink (-1) now, faster the longer it's held; 0 lets go. */
    private double climb(int way) {
        if (way != climbWay) climbTicks = 0;
        climbWay = way;
        double full = verticalSpeed.get(), rampTicks = climbRamp.get() * 20, now = full;
        if (full > GENTLE_CLIMB && climbTicks < rampTicks) now = GENTLE_CLIMB + (full - GENTLE_CLIMB) * climbTicks / rampTicks;
        climbTicks++;
        return way * now * verticalScale / 20;
    }

    /** Blocks the player's box can move along (dirX, dirZ) before touching a block, up to max. */
    private double clearanceAhead(double dirX, double dirZ, double max) {
        Vec3d probe = new Vec3d(dirX * max, 0, dirZ * max);
        Vec3d allowed = Entity.adjustMovementForCollisions(mc.player, probe, mc.player.getBoundingBox(), mc.world, List.of());
        // The sweep stops at the first block on either axis; the distance along the flight direction is what's left
        return Math.max(0, allowed.x * dirX + allowed.z * dirZ);
    }

    /** Whether a block is within the given distance under the player's box. */
    private boolean groundBelow(double distance) {
        return groundGap(distance) < distance - 1.0E-4;
    }

    /** Blocks the player's box can sink before touching a block, up to max. */
    private double groundGap(double max) {
        return -Entity.adjustMovementForCollisions(mc.player, new Vec3d(0, -max, 0), mc.player.getBoundingBox(), mc.world, List.of()).y;
    }

    private static double key(boolean pressed) {
        return pressed ? 1 : 0;
    }
}
