package dev.onfocus.addon.modules;

import dev.onfocus.addon.work.Hands;
import dev.onfocus.addon.ui.Readiness;
import dev.onfocus.addon.InventoryLock;
import dev.onfocus.addon.ModuleLog;
import dev.onfocus.addon.OnFocusAddon;
import dev.onfocus.addon.hud.ModuleStatus;
import dev.onfocus.addon.wither.SupportField;
import dev.onfocus.addon.wither.WitherBlast;
import meteordevelopment.meteorclient.events.render.Render2DEvent;
import meteordevelopment.meteorclient.events.render.Render3DEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.renderer.ShapeMode;
import meteordevelopment.meteorclient.renderer.text.TextRenderer;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.ColorSetting;
import meteordevelopment.meteorclient.settings.DoubleSetting;
import meteordevelopment.meteorclient.settings.EnumSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.systems.modules.combat.CrystalAura;
import meteordevelopment.meteorclient.utils.entity.DamageUtils;
import meteordevelopment.meteorclient.utils.player.FindItemResult;
import meteordevelopment.meteorclient.utils.player.InvUtils;
import meteordevelopment.meteorclient.utils.player.PlayerUtils;
import meteordevelopment.meteorclient.utils.player.Rotations;
import meteordevelopment.meteorclient.utils.render.NametagUtils;
import meteordevelopment.meteorclient.utils.render.color.SettingColor;
import meteordevelopment.meteorclient.utils.world.BlockUtils;
import meteordevelopment.orbit.EventHandler;
import meteordevelopment.orbit.EventPriority;
import net.minecraft.block.BlockState;
import net.minecraft.block.Blocks;
import net.minecraft.client.gui.screen.ingame.HandledScreen;
import net.minecraft.client.world.ClientWorld;
import net.minecraft.entity.Entity;
import net.minecraft.entity.boss.WitherEntity;
import net.minecraft.entity.decoration.EndCrystalEntity;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.Hand;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.MathHelper;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.RaycastContext;
import org.joml.Vector3d;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Kills withers nearby with end crystals. Puts obsidian as close to the wither as it can, in a pillar if
 * the wither hovers over open ground, a crystal on it, and blows it up at the very tick the wither can be
 * hurt again. Out of crystals, or with no place for one, it hits the wither with the best sword instead.
 * <p>
 * Works in steps of one action a tick; every step is worked out anew from what the world looks like now,
 * so a wither that moves away or breaks the obsidian only changes what the next step is.
 * <p>
 * Flying up with {@link ElytraControl} it has the flight brake and hover beside the wither, and high above
 * the ground, with nothing to build a pillar on, it tries obsidian in mid-air. Against a wither at our own
 * level it first puts obsidian between it and us, which stops both the crystals' blasts and the skulls.
 */
public class WitherAura extends Module implements ModuleStatus.Source, Readiness {
    public enum AirPlace { Never, NoGround, Always }

    /** What half a heart of our own costs in wither health. */
    private static final double SELF_COST = 4;
    /** Withers this near are fought first, however healthy: the others are out of a crystal's reach. */
    private static final double NEAR = 8;
    /** Health always left after our own crystal, unless a totem is in hand: then such a crystal is only the last choice. */
    private static final float HEALTH_LEFT = 4;
    private static final double TOTEM_COST = 50;
    /** Spots looked into properly in one tick, the most promising first. */
    private static final int MAX_CHECKED = 40;
    private static final int BAD_SPOT_TICKS = 40;
    /** Ticks without anything to do for crystals before the sword is taken out. */
    private static final int SWORD_AFTER = 10;
    /** Health to gain above the limit before attacking again, so it doesn't stop and start with every hit. */
    private static final double HEALTH_REGAINED = 4;
    private static final int WARN_EVERY = 200;
    private static final String LOW_HEALTH = "low health";
    /** Blocks a tick of our own above which nothing is placed: it would be out of reach before it's of use. */
    private static final double MAX_PLACE_SPEED = 0.8;
    /** Where the flight stops: blocks from the wither, seen from above, and how much of the way there is flown each tick. */
    private static final double HOVER_AT = 2.5, BRAKING = 0.3;
    /** How far above or below a wither the flight brakes for it. */
    private static final double HOVER_HEIGHT = 12;
    /** A wither at most this far above our feet is at our level: its crystals aren't screened by the block under them. */
    private static final double LEVEL_ABOVE = 2.5, LEVEL_BELOW = 4;
    /** Blocks a tick of our own up to which we stand: walking, the shield would be in the way. */
    private static final double STANDING = 0.15;
    /** Damage a shield block has to spare us, and the most of them between two hits, so the fight goes on. */
    private static final float SHIELD_WORTH = 1;
    private static final int SHIELD_BLOCKS = 5;
    /** Ticks without a hit after which weaker crystals are good enough. */
    private static final int WEAK_AFTER = 40;
    /** Blocks in mid-air refused in a row before we stop trying. */
    private static final int AIR_REFUSALS = 3;
    /** How much further than set something may have got between deciding on it and doing it. */
    private static final double SLACK = 0.5;

    /** A block to have the crystal on, and how many blocks of obsidian it takes to get there. */
    private record Spot(BlockPos base, int index, int cost, double bound) {}
    private record Plan(BlockPos base, BlockPos build, boolean inAir) {}
    private record Weapon(int slot, float damage) {}

    private final SettingGroup sgGeneral = settings.getDefaultGroup();
    private final SettingGroup sgCrystals = settings.createGroup("Crystals");
    private final SettingGroup sgSword = settings.createGroup("Sword");
    private final SettingGroup sgSafety = settings.createGroup("Safety");
    private final SettingGroup sgHighlight = settings.createGroup("Highlight");

    // ---- General ----

    private final Setting<Double> targetRange = sgGeneral.add(new DoubleSetting.Builder()
        .name("target-range")
        .description("How near a wither has to be to be attacked.")
        .defaultValue(12)
        .range(1, 32)
        .sliderRange(4, 20)
        .build()
    );

    private final Setting<Boolean> rotate = sgGeneral.add(new BoolSetting.Builder()
        .name("rotate")
        .description("Looks, for the server only, at what it places or hits.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> hover = sgGeneral.add(new BoolSetting.Builder()
        .name("hover-at-wither")
        .description("Flying at a wither with Elytra Control, brakes and hovers beside it until it's dead. Fly any way but towards it to leave.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> refill = sgGeneral.add(new BoolSetting.Builder()
        .name("refill-hotbar")
        .description("Moves crystals and obsidian from the inventory to an empty hotbar slot when the hotbar has none.")
        .defaultValue(true)
        .build()
    );

    // ---- Crystals ----

    private final Setting<Boolean> useCrystals = sgCrystals.add(new BoolSetting.Builder()
        .name("crystals")
        .description("Attacks with end crystals. They leave craters; off = sword only.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Double> minDamage = sgCrystals.add(new DoubleSetting.Builder()
        .name("min-damage")
        .description("The least health a crystal has to take from the wither to be worth it (unless less kills it). Right beside the wither it takes about 75.")
        .defaultValue(25)
        .range(1, 80)
        .sliderRange(5, 70)
        .visible(useCrystals::get)
        .build()
    );

    private final Setting<Double> maxSelfDamage = sgCrystals.add(new DoubleSetting.Builder()
        .name("max-self-damage")
        .description("The most damage (in half hearts) one crystal may do to you.")
        .defaultValue(8)
        .range(0, 36)
        .sliderRange(0, 20)
        .visible(useCrystals::get)
        .build()
    );

    private final Setting<Double> placeRange = sgCrystals.add(new DoubleSetting.Builder()
        .name("place-range")
        .description("How far away obsidian and crystals are placed.")
        .defaultValue(4.5)
        .range(1, 6)
        .sliderRange(2, 6)
        .visible(useCrystals::get)
        .build()
    );

    private final Setting<Double> breakRange = sgCrystals.add(new DoubleSetting.Builder()
        .name("break-range")
        .description("How far away crystals are hit, to their nearest side. Lower it to 3 if the server refuses the hits.")
        .defaultValue(4.5)
        .range(1, 6)
        .sliderRange(2, 6)
        .visible(useCrystals::get)
        .build()
    );

    private final Setting<Integer> maxSupport = sgCrystals.add(new IntSetting.Builder()
        .name("max-obsidian")
        .description("The most obsidian placed in a row to get a crystal up to the wither. 0 = only on obsidian and bedrock already there.")
        .defaultValue(5)
        .range(0, 8)
        .sliderRange(0, 8)
        .visible(useCrystals::get)
        .build()
    );

    private final Setting<Double> obsidianCost = sgCrystals.add(new DoubleSetting.Builder()
        .name("obsidian-saving")
        .description("How much more health a crystal has to take from the wither for every block of obsidian placed for it. Higher = less obsidian and more use of what stands already, but a slower kill.")
        .defaultValue(12)
        .range(0, 40)
        .sliderRange(0, 30)
        .visible(useCrystals::get)
        .build()
    );

    private final Setting<AirPlace> airPlace = sgCrystals.add(new EnumSetting.Builder<AirPlace>()
        .name("air-place")
        .description("Obsidian in mid-air. NoGround: only with nothing near to build on, when fighting high up. Anticheats may refuse it; after a few refusals it isn't tried again.")
        .defaultValue(AirPlace.NoGround)
        .visible(useCrystals::get)
        .build()
    );

    private final Setting<Integer> placeDelay = sgCrystals.add(new IntSetting.Builder()
        .name("place-delay")
        .description("Ticks between two placements.")
        .defaultValue(2)
        .range(1, 20)
        .sliderRange(1, 10)
        .visible(useCrystals::get)
        .build()
    );

    // ---- Sword ----

    private final Setting<Boolean> useSword = sgSword.add(new BoolSetting.Builder()
        .name("sword")
        .description("Hits the wither with the best sword or axe in the hotbar when crystals can't be used, or when one hit finishes it.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Double> swordRange = sgSword.add(new DoubleSetting.Builder()
        .name("sword-range")
        .description("How far away the wither is hit, to its nearest side.")
        .defaultValue(3)
        .range(1, 6)
        .sliderRange(2, 6)
        .visible(useSword::get)
        .build()
    );

    private final Setting<Integer> minDurability = sgSword.add(new IntSetting.Builder()
        .name("min-durability")
        .description("Weapons with less durability left than this aren't used.")
        .defaultValue(20)
        .range(1, 2000)
        .sliderRange(1, 200)
        .visible(useSword::get)
        .build()
    );

    // ---- Safety ----

    private final Setting<Double> minHealth = sgSafety.add(new DoubleSetting.Builder()
        .name("min-health")
        .description("Without totems, stops attacking while health plus absorption (in half hearts) is below this. With a totem left it fights on.")
        .defaultValue(10)
        .range(0, 36)
        .sliderRange(0, 20)
        .build()
    );

    private final Setting<Integer> minTotems = sgSafety.add(new IntSetting.Builder()
        .name("min-totems")
        .description("Stops attacking with fewer totems than this. 0 = fights without totems too.")
        .defaultValue(1)
        .range(0, 36)
        .sliderRange(0, 10)
        .build()
    );

    private final Setting<Boolean> shield = sgSafety.add(new BoolSetting.Builder()
        .name("shield")
        .description("Puts obsidian between you and a wither at your level, against its skulls and the blasts of the crystals. Only while you stand or hover.")
        .defaultValue(true)
        .visible(useCrystals::get)
        .build()
    );

    private final Setting<Boolean> pauseOnUse = sgSafety.add(new BoolSetting.Builder()
        .name("pause-on-use")
        .description("Waits while you eat, drink or block.")
        .defaultValue(true)
        .build()
    );

    // ---- Highlight ----

    private final Setting<Boolean> highlight = sgHighlight.add(new BoolSetting.Builder()
        .name("highlight")
        .description("Shows every loaded wither through walls, with its health and distance.")
        .defaultValue(true)
        .build()
    );

    private final Setting<SettingColor> color = sgHighlight.add(new ColorSetting.Builder()
        .name("color")
        .description("Colour of the withers.")
        .defaultValue(new SettingColor(190, 90, 255))
        .visible(highlight::get)
        .build()
    );

    private final Setting<SettingColor> targetColor = sgHighlight.add(new ColorSetting.Builder()
        .name("target-color")
        .description("Colour of the wither being attacked.")
        .defaultValue(new SettingColor(255, 70, 70))
        .visible(highlight::get)
        .build()
    );

    private final Setting<Double> textScale = sgHighlight.add(new DoubleSetting.Builder()
        .name("text-scale")
        .description("Size of the text over the withers.")
        .defaultValue(1.2)
        .range(0.5, 4)
        .sliderRange(0.5, 3)
        .visible(highlight::get)
        .build()
    );

    private final Setting<Boolean> announce = sgHighlight.add(new BoolSetting.Builder()
        .name("announce")
        .description("Says in chat where a wither has come into view.")
        .defaultValue(true)
        .build()
    );

    private final ModuleLog log = new ModuleLog("wither-aura", "WitherAura");

    private ClientWorld world;
    private long tick;
    private final List<WitherEntity> withers = new ArrayList<>();
    private final Set<UUID> announced = new HashSet<>();
    /** Withers we have hit, and the tick of the first hit. */
    private final Map<Integer, Long> fought = new HashMap<>();
    private int kills;
    /** Used since the last kill. */
    private int usedCrystals, usedSupport, usedShield;

    private WitherEntity target;
    private Vec3d lastTargetPos;
    /** Blocks a tick, smoothed: the client only gets the wither's position every few ticks. */
    private Vec3d targetSpeed = Vec3d.ZERO;
    private long lastHit;
    private long lastCrystalWork;
    private long lastCrystalHit;
    /** Shield blocks placed since the last hit. */
    private int shieldBlocks;

    /** Crystals hit already, and when: gone as far as we're concerned until the server says otherwise. */
    private final Map<Integer, Long> hitCrystals = new HashMap<>();
    private BlockPos pendingCrystal;
    private long pendingUntil;
    private final Map<BlockPos, Long> pendingBlocks = new HashMap<>();
    private final Map<BlockPos, Long> badSpots = new HashMap<>();
    private long nextPlace;
    private SupportField field;

    /** The slot held before the sword was taken out, -1 if it wasn't. */
    private int slotBefore = -1;
    private String pauseReason;
    private long nextWarning;
    private boolean warnedEmpty;
    private boolean warnedObsidian;

    /** How far we moved in the last tick, and where the eyes will be once this tick's move is sent. */
    private Vec3d selfMove = Vec3d.ZERO, lastSelfPos, eyes = Vec3d.ZERO;
    private final Set<BlockPos> airBlocks = new HashSet<>();
    private int airRefusals;

    public WitherAura() {
        super(OnFocusAddon.SURVIVAL, "wither-aura", "Kills withers nearby with end crystals on obsidian it places itself, or with a sword, and shows where they are.");
    }

    @Override
    public List<Check> readiness() {
        List<Check> checks = new ArrayList<>();
        if (useCrystals.get()) {
            int crystals = Hands.count(stack -> stack.isOf(Items.END_CRYSTAL)), obsidian = Hands.count(stack -> stack.isOf(Items.OBSIDIAN));
            checks.add(Check.better(crystals > 0, crystals + " end crystals", "No end crystals: only the sword is left"));
            checks.add(Check.better(obsidian > 0, obsidian + " obsidian", "No obsidian: crystals only go where some already is"));
        }
        if (useSword.get()) checks.add(Check.better(Hands.count(stack -> stack.isIn(ItemTags.SWORDS)) > 0, "A sword", "No sword"));
        if (Modules.get().isActive(CrystalAura.class)) checks.add(new Check(Level.WARNING, "Crystal Aura is on too: they get in each other's way"));
        return checks;
    }

    @Override
    public void onActivate() {
        reset();
        kills = 0;
        announced.clear();
        if (Modules.get().get(CrystalAura.class).isActive()) {
            warning("Crystal Aura is on too: turn it off, or they get in each other's way.");
        }
    }

    @Override
    public void onDeactivate() {
        if (mc.player != null && mc.interactionManager != null) putSwordAway();
        if (kills > 0) log.info("Turned off, withers killed: " + kills);
        reset();
    }

    private void reset() {
        world = mc.world;
        withers.clear();
        fought.clear();
        hitCrystals.clear();
        pendingBlocks.clear();
        badSpots.clear();
        pendingCrystal = null;
        slotBefore = -1;
        pauseReason = null;
        warnedEmpty = false;
        warnedObsidian = false;
        lastSelfPos = null;
        airBlocks.clear();
        airRefusals = 0;
        nextPlace = 0;
        nextWarning = 0;
        setTarget(null);
    }

    @Override
    public ModuleStatus status() {
        return target == null ? null : new ModuleStatus(Math.round(target.getHealth()) + " HP", target.getHealth() / target.getMaxHealth(), pauseReason);
    }

    @Override
    public String getInfoString() {
        if (pauseReason != null && target != null) return pauseReason;
        if (target != null) return Math.round(target.getHealth()) + " HP";
        return kills > 0 ? kills + " killed" : null;
    }

    // ---- Ticking ----

    /** After the other modules, so a meal or a totem swap started this tick goes first. */
    @EventHandler(priority = EventPriority.LOWEST)
    private void onTick(TickEvent.Pre event) {
        if (mc.player == null || mc.world == null || mc.interactionManager == null) return;
        if (world != mc.world) reset();
        tick++;
        Vec3d self = mc.player.getPos();
        selfMove = lastSelfPos == null || self.distanceTo(lastSelfPos) > 10 ? Vec3d.ZERO : self.subtract(lastSelfPos);
        lastSelfPos = self;
        eyes = mc.player.getEyePos().add(selfMove);

        findWithers();
        forget();
        pickTarget();
        if (target == null) {
            pauseReason = null;
            putSwordAway();
            return;
        }

        String reason = whyPause();
        if (reason != null && !reason.equals(pauseReason) && tick >= nextWarning) {
            warning("Not attacking: %s.", reason);
            nextWarning = tick + WARN_EVERY;
        }
        pauseReason = reason;
        if (reason != null || !mc.player.isAlive() || mc.player.isSpectator()) return;
        if (mc.currentScreen instanceof HandledScreen || pauseOnUse.get() && mc.player.isUsingItem()) return;

        if (refill.get() && useCrystals.get() && (refill(Items.END_CRYSTAL) || maxSupport.get() > 0 && refill(Items.OBSIDIAN))) return;

        Weapon weapon = useSword.get() && inSwordRange() ? findWeapon() : null;
        boolean finisher = weapon != null && slotBefore >= 0 && weapon.damage >= target.getHealth();
        if (!finisher && useCrystals.get() && attackWithCrystals()) lastCrystalWork = tick;
        else if (weapon != null && (finisher || tick - lastCrystalWork > SWORD_AFTER)) attackWithSword(weapon);
    }

    private void findWithers() {
        withers.clear();
        for (Entity entity : mc.world.getEntities()) {
            if (!(entity instanceof WitherEntity wither)) continue;
            if (wither.isDead()) {
                Long since = fought.remove(wither.getId());
                if (since != null) onKill(tick - since);
                continue;
            }
            if (wither.isRemoved()) continue;
            withers.add(wither);
            if (announce.get() && announced.add(wither.getUuid())) {
                String message = "Wither at (highlight)%d %d %d(default), %d blocks away.".formatted(
                    wither.getBlockX(), wither.getBlockY(), wither.getBlockZ(), Math.round(mc.player.distanceTo(wither)));
                info(message);
                log.info(message);
            }
        }
    }

    private void onKill(long ticks) {
        kills++;
        String message = "Wither killed in (highlight)%.1f(default) s, %d in all.".formatted(ticks / 20.0, kills);
        info(message);
        log.info(message + " Crystals %d, obsidian under them %d, for the shield %d.".formatted(usedCrystals, usedSupport, usedShield));
        usedCrystals = usedSupport = usedShield = 0;
    }

    /** Drops what the server has answered by now, and notes the spots where nothing came of it. */
    private void forget() {
        int answer = answerTicks();
        hitCrystals.values().removeIf(at -> tick - at > answer);
        badSpots.values().removeIf(until -> tick >= until);
        pendingBlocks.entrySet().removeIf(entry -> {
            if (tick - entry.getValue() <= answer) return false;
            boolean refused = mc.world.getBlockState(entry.getKey()).isReplaceable();
            if (refused) badSpots.put(entry.getKey(), tick + BAD_SPOT_TICKS);
            if (airBlocks.remove(entry.getKey())) {
                airRefusals = refused ? airRefusals + 1 : 0;
                if (airRefusals == AIR_REFUSALS) warning("The server refuses obsidian in mid-air: fight withers near the ground.");
            }
            return true;
        });
        if (pendingCrystal != null && tick >= pendingUntil) {
            badSpots.put(pendingCrystal, tick + BAD_SPOT_TICKS);
            pendingCrystal = null;
        }
    }

    private void pickTarget() {
        WitherEntity best = null;
        double range = targetRange.get();
        // Stays with the one it's on while that is near: a hurt wither left alone heals
        if (target != null && withers.contains(target) && mc.player.distanceTo(target) <= Math.min(NEAR, range)) best = target;
        else {
            for (WitherEntity wither : withers) {
                // One that was just built can't be hurt until its timer runs out
                if (wither.getInvulnerableTimer() > 0 || mc.player.distanceTo(wither) > range) continue;
                if (best == null || better(wither, best)) best = wither;
            }
        }
        if (best != target) setTarget(best);
        if (target == null) return;

        Vec3d pos = target.getPos();
        if (lastTargetPos != null) targetSpeed = targetSpeed.multiply(0.6).add(pos.subtract(lastTargetPos).multiply(0.4));
        lastTargetPos = pos;
    }

    private boolean better(WitherEntity a, WitherEntity b) {
        boolean nearA = mc.player.distanceTo(a) <= NEAR, nearB = mc.player.distanceTo(b) <= NEAR;
        return nearA != nearB ? nearA : a.getHealth() < b.getHealth();
    }

    private void setTarget(WitherEntity wither) {
        target = wither;
        lastTargetPos = null;
        targetSpeed = Vec3d.ZERO;
        lastHit = tick - 100;
        lastCrystalHit = tick;
        shieldBlocks = 0;
        lastCrystalWork = tick;
    }

    private String whyPause() {
        int totems = InvUtils.find(Items.TOTEM_OF_UNDYING).count();
        double health = totems > 0 ? 0 : minHealth.get();
        if (health > 0 && LOW_HEALTH.equals(pauseReason)) health += HEALTH_REGAINED;
        if (health > 0 && PlayerUtils.getTotalHealth() < Math.min(health, Math.max(minHealth.get(), mc.player.getMaxHealth()))) return LOW_HEALTH;
        if (minTotems.get() > 0 && totems < minTotems.get()) return "too few totems";
        return null;
    }

    private int pingTicks() {
        return MathHelper.ceil(PlayerUtils.getPing() / 50.0);
    }

    /** Ticks the server gets to answer before we take it for a no. */
    private int answerTicks() {
        return Math.min(pingTicks(), 20) + 4;
    }

    /**
     * For {@link ElytraControl}: the most blocks a tick to fly in this direction (a unit vector). Only what goes
     * towards a wither we're after is slowed, so flying off is never in the way.
     */
    double flightLimit(double dirX, double dirZ) {
        if (!isActive() || !hover.get() || pauseReason != null || world != mc.world) return Double.MAX_VALUE;
        double limit = Double.MAX_VALUE;
        for (WitherEntity wither : withers) {
            if (wither.isRemoved() || wither.isDead() || wither.getInvulnerableTimer() > 0) continue;
            double x = wither.getX() - mc.player.getX(), z = wither.getZ() - mc.player.getZ(), far = Math.hypot(x, z);
            if (Math.abs(wither.getY() - mc.player.getY()) > HOVER_HEIGHT || far > 24) continue;
            // Aimed past it: not flying at this one
            double ahead = x * dirX + z * dirZ;
            if (ahead <= 0 || Math.abs(x * dirZ - z * dirX) > targetRange.get() / 2) continue;
            limit = Math.min(limit, Math.max(0, far - HOVER_AT) * BRAKING);
        }
        return limit;
    }

    private boolean targetHurtable() {
        return WitherBlast.canHurt(target.hurtTime, tick - lastHit, pingTicks());
    }

    private void onHit() {
        lastHit = tick;
        lastCrystalHit = tick;
        shieldBlocks = 0;
        fought.putIfAbsent(target.getId(), tick);
    }

    // ---- Crystals ----

    /** @return whether there's something going on with crystals, waiting for the right tick included */
    private boolean attackWithCrystals() {
        EndCrystalEntity crystal = bestCrystal();
        if (placeShield(crystal)) return true;
        if (crystal != null) {
            pendingCrystal = null;
            if (targetHurtable()) hitCrystal(crystal);
            return true;
        }
        if (pendingCrystal != null) return true;

        FindItemResult crystals = InvUtils.findInHotbar(Items.END_CRYSTAL);
        if (!crystals.found()) {
            if (!warnedEmpty) warning("No end crystals in the hotbar%s.", useSword.get() ? ", only the sword is left" : "");
            warnedEmpty = true;
            return false;
        }
        warnedEmpty = false;
        if (tick < nextPlace || selfMove.length() > MAX_PLACE_SPEED) return tick - lastCrystalWork <= 1;

        FindItemResult obsidian = InvUtils.findInHotbar(Items.OBSIDIAN);
        Plan plan = plan(obsidian.found() ? Math.min(maxSupport.get(), obsidian.count()) : 0);
        if (plan == null) {
            if (!obsidian.found() && maxSupport.get() > 0 && !warnedObsidian) {
                warning("No obsidian in the hotbar and none in place near the wither.");
                warnedObsidian = true;
            }
            return false;
        }
        if (obsidian.found()) warnedObsidian = false;

        boolean building = plan.build != null;
        FindItemResult item = building ? obsidian : crystals;
        if (!item.isOffhand() && !InventoryLock.claim(this, InventoryLock.WORK)) return true;

        nextPlace = tick + placeDelay.get();
        if (building) {
            usedSupport++;
            placeObsidian(obsidian, plan.build, plan.inAir);
        } else {
            usedCrystals++;
            pendingCrystal = plan.base;
            pendingUntil = tick + answerTicks();
            BlockHitResult hit = faceHit(plan.base);
            act(hit.getPos(), new Box(hit.getBlockPos()), placeRange.get(), () -> placeWith(item, hit), () -> pendingCrystal = null);
        }
        return true;
    }

    /**
     * Against a wither at our level: one more block of obsidian in front of us, if it spares us damage.
     * @param crystal the one to be blown up next, null if there's none yet
     */
    private boolean placeShield(EndCrystalEntity crystal) {
        if (!shield.get() || shieldBlocks >= SHIELD_BLOCKS || selfMove.horizontalLength() > STANDING) return false;
        double above = target.getY() - mc.player.getY();
        if (above > LEVEL_ABOVE || above < -LEVEL_BELOW || mc.player.distanceTo(target) > NEAR) return false;
        FindItemResult obsidian = InvUtils.findInHotbar(Items.OBSIDIAN);
        if (!obsidian.found()) return false;

        // No crystal yet: it will stand about here, on our side of the wither
        Vec3d feet = target.getPos();
        Vec3d threat = crystal != null ? crystal.getPos()
            : feet.add(mc.player.getPos().subtract(feet).multiply(1, 0, 1).normalize().multiply(1.3));
        BlockPos block = shieldBlock(threat);
        if (block == null) return false;
        // Waits for its turn rather than let the crystal go off with the shield half done
        if (tick < nextPlace) return true;
        if (!obsidian.isOffhand() && !InventoryLock.claim(this, InventoryLock.WORK)) return true;

        nextPlace = tick + 1;
        shieldBlocks++;
        usedShield++;
        placeObsidian(obsidian, block, !hasSolidBeside(block));
        return true;
    }

    /** The block right beside us that takes the most off a blast at {@code threat}, or the one to place under it first. */
    private BlockPos shieldBlock(Vec3d threat) {
        float open = selfDamage(threat, null);
        if (open < SHIELD_WORTH) return null;
        Box body = mc.player.getBoundingBox();
        List<Box> taken = new ArrayList<>();
        for (Entity entity : mc.world.getOtherEntities(null, body.expand(3))) {
            if (entity.intersectionChecked && !hitCrystals.containsKey(entity.getId())) taken.add(entity.getBoundingBox());
        }
        boolean midAir = airRefusals < AIR_REFUSALS && airPlace.get() != AirPlace.Never;

        BlockPos best = null;
        float least = open - SHIELD_WORTH;
        for (BlockPos pos : BlockPos.iterate(
            MathHelper.floor(body.minX) - 1, MathHelper.floor(body.minY), MathHelper.floor(body.minZ) - 1,
            MathHelper.floor(body.maxX) + 1, MathHelper.floor(body.maxY), MathHelper.floor(body.maxZ) + 1)) {
            if (!canShield(pos, taken)) continue;
            BlockPos first = pos;
            if (!midAir && !hasSolidBeside(pos)) {
                first = pos.down();
                if (!canShield(first, taken) || !hasSolidBeside(first)) continue;
            }
            float left = selfDamage(threat, pos);
            if (left < least) {
                least = left;
                best = first.toImmutable();
            }
        }
        return best;
    }

    private boolean canShield(BlockPos pos, List<Box> taken) {
        return mc.world.getBlockState(pos).isReplaceable() && mc.world.isInBuildLimit(pos)
            && !badSpots.containsKey(pos) && !pendingBlocks.containsKey(pos)
            && distance(new Box(pos)) <= placeRange.get() && free(new Box(pos), taken);
    }

    private boolean hasSolidBeside(BlockPos pos) {
        for (Direction side : Direction.values()) {
            BlockState state = mc.world.getBlockState(pos.offset(side));
            if (!state.isReplaceable() && !BlockUtils.isClickable(state.getBlock())) return true;
        }
        return false;
    }

    /** What a crystal at {@code blast} would do to us with one more block of obsidian at {@code extra}. */
    private float selfDamage(Vec3d blast, BlockPos extra) {
        DamageUtils.RaycastFactory blocks = extra == null ? DamageUtils.HIT_FACTORY
            : DamageUtils.getOverridingHitFactory(extra.toImmutable(), Blocks.OBSIDIAN.getDefaultState());
        return DamageUtils.crystalDamage(mc.player, mc.player.getPos(), mc.player.getBoundingBox(), blast, blocks);
    }

    private void placeObsidian(FindItemResult obsidian, BlockPos pos, boolean inAir) {
        pendingBlocks.put(pos, tick);
        if (inAir) airBlocks.add(pos);
        BlockHitResult hit = buildHit(pos);
        act(hit.getPos(), new Box(hit.getBlockPos()), placeRange.get(), () -> placeWith(obsidian, hit), () -> {
            pendingBlocks.remove(pos);
            airBlocks.remove(pos);
        });
    }

    private EndCrystalEntity bestCrystal() {
        Vec3d ahead = targetSpeed.multiply(Math.min(4, pingTicks()));
        EndCrystalEntity best = null;
        double bestScore = 0;
        for (Entity entity : mc.world.getEntities()) {
            if (!(entity instanceof EndCrystalEntity crystal) || crystal.isRemoved() || hitCrystals.containsKey(crystal.getId())) continue;
            if (distance(crystal.getBoundingBox()) > breakRange.get()) continue;
            Vec3d pos = crystal.getPos();
            double score = score(pos, crystal.getBlockPos().down(), ahead);
            if (score > bestScore) {
                best = crystal;
                bestScore = score;
            }
        }
        return best;
    }

    private void hitCrystal(EndCrystalEntity crystal) {
        hitCrystals.put(crystal.getId(), tick);
        long hitBefore = lastHit;
        onHit();
        act(crystal.getBoundingBox().getCenter(), crystal.getBoundingBox(), breakRange.get(), () -> {
            mc.interactionManager.attackEntity(mc.player, crystal);
            mc.player.swingHand(Hand.MAIN_HAND);
        }, () -> {
            hitCrystals.remove(crystal.getId());
            lastHit = hitBefore;
        });
    }

    /** What a crystal there is worth: wither health taken, less what it costs us. 0 or less = don't. */
    private double score(Vec3d crystal, BlockPos base, Vec3d ahead) {
        Vec3d feet = target.getPos().add(ahead);
        double distance = feet.distanceTo(crystal);
        if (!enough(WitherBlast.damage(distance, 1))) return 0;

        float self = DamageUtils.crystalDamage(mc.player, crystal, false, base);
        // Flying, the blast finds us a move further on
        if (selfMove.lengthSquared() > 0.04) self = Math.max(self, DamageUtils.crystalDamage(mc.player, crystal, true, base));
        boolean risky = self > 0 && PlayerUtils.getTotalHealth() - self < HEALTH_LEFT;
        if (self > maxSelfDamage.get() || risky && !InvUtils.testInHands(Items.TOTEM_OF_UNDYING)) return 0;

        float damage = WitherBlast.damage(distance, exposure(crystal, target.getBoundingBox().offset(ahead), base));
        if (!enough(damage)) return 0;
        return Math.max(0.1, Math.min(damage, target.getHealth()) - self * SELF_COST - (risky ? TOTEM_COST : 0));
    }

    private boolean enough(float damage) {
        // Nothing that good for a while: better a weak crystal than none
        double least = tick - lastCrystalHit > WEAK_AFTER ? minDamage.get() / 3 : minDamage.get();
        return damage >= Math.min(least, target.getHealth());
    }

    /** How much of the box an explosion sees, by the game's own grid of rays, with {@code base} taken for a full block. */
    private double exposure(Vec3d source, Box box, BlockPos base) {
        Box block = new Box(base);
        double stepX = 1 / (box.getLengthX() * 2 + 1), stepY = 1 / (box.getLengthY() * 2 + 1), stepZ = 1 / (box.getLengthZ() * 2 + 1);
        double offsetX = (1 - Math.floor(1 / stepX) * stepX) / 2, offsetZ = (1 - Math.floor(1 / stepZ) * stepZ) / 2;
        int seen = 0, all = 0;
        for (double x = 0; x <= 1; x += stepX) {
            for (double y = 0; y <= 1; y += stepY) {
                for (double z = 0; z <= 1; z += stepZ) {
                    Vec3d point = new Vec3d(
                        MathHelper.lerp(x, box.minX, box.maxX) + offsetX,
                        MathHelper.lerp(y, box.minY, box.maxY),
                        MathHelper.lerp(z, box.minZ, box.maxZ) + offsetZ);
                    all++;
                    if (block.raycast(point, source).isPresent()) continue;
                    HitResult hit = mc.world.raycast(new RaycastContext(point, source, RaycastContext.ShapeType.COLLIDER, RaycastContext.FluidHandling.NONE, mc.player));
                    if (hit.getType() == HitResult.Type.MISS) seen++;
                }
            }
        }
        return all == 0 ? 0 : (double) seen / all;
    }

    // ---- Where to place ----

    /** @param blocks how much obsidian may be placed for it */
    private Plan plan(int blocks) {
        int radius = MathHelper.ceil(placeRange.get()) + 1;
        if (field == null || field.size != radius * 2 + 1) field = new SupportField(radius);
        BlockPos center = BlockPos.ofFloored(eyes);
        BlockPos corner = center.add(-radius, -radius, -radius);

        // By the time the crystal is there and hit, the wither will have moved on
        Vec3d ahead = targetSpeed.multiply(Math.min(6, pingTicks() + 2));
        Vec3d feet = target.getPos().add(ahead);
        Box targetBox = target.getBoundingBox().offset(ahead);

        List<Box> bodies = new ArrayList<>(), anything = new ArrayList<>();
        for (Entity entity : mc.world.getOtherEntities(null, new Box(center).expand(radius + 2))) {
            if (hitCrystals.containsKey(entity.getId())) continue;
            anything.add(entity.getBoundingBox());
            if (entity.intersectionChecked) bodies.add(entity.getBoundingBox());
        }
        anything.add(targetBox);
        bodies.add(targetBox);
        // Nothing in our own way
        bodies.add(mc.player.getBoundingBox().stretch(selfMove.multiply(3)));

        List<Spot> spots = new ArrayList<>();
        for (BlockPos pos : BlockPos.iterate(corner, corner.add(field.size - 1, field.size - 1, field.size - 1))) {
            int index = field.index(pos.getX() - corner.getX(), pos.getY() - corner.getY(), pos.getZ() - corner.getZ());
            BlockState state = mc.world.getBlockState(pos);
            boolean near = distance(new Box(pos)) <= placeRange.get() && !badSpots.containsKey(pos);
            boolean solid = !state.isReplaceable();
            byte kind = 0;
            if (solid) {
                if (!BlockUtils.isClickable(state.getBlock())) kind = SupportField.SOLID;
            } else if (blocks > 0 && near && mc.world.isInBuildLimit(pos) && free(new Box(pos), bodies)) kind = SupportField.FREE;
            field.set(index, kind);

            boolean base = state.isOf(Blocks.OBSIDIAN) || state.isOf(Blocks.BEDROCK);
            if (!near || !base && kind != SupportField.FREE) continue;
            BlockPos up = pos.up();
            Vec3d crystal = Vec3d.ofBottomCenter(up);
            float bound = WitherBlast.damage(feet.distanceTo(crystal), 1);
            if (!enough(bound) || !mc.world.isAir(up) || !free(new Box(up).stretch(0, 1, 0), anything)) continue;
            if (distance(new Box(crystal.x - 1, crystal.y, crystal.z - 1, crystal.x + 1, crystal.y + 2, crystal.z + 1)) > breakRange.get()) continue;
            spots.add(new Spot(pos.toImmutable(), index, base ? 0 : -1, Math.min(bound, target.getHealth())));
        }
        if (spots.isEmpty()) return null;

        AirPlace air = airRefusals >= AIR_REFUSALS || blocks == 0 ? AirPlace.Never : airPlace.get();
        Plan plan = air == AirPlace.Always ? null : choose(spots, corner, blocks, false, ahead);
        return plan != null || air == AirPlace.Never ? plan : choose(spots, corner, blocks, true, ahead);
    }

    /** The best of the spots, by what the crystal does there and how much it takes to get obsidian to it. */
    private Plan choose(List<Spot> spots, BlockPos corner, int blocks, boolean inAir, Vec3d ahead) {
        if (blocks > 0) field.solve(blocks, inAir);
        List<Spot> ranked = new ArrayList<>();
        for (Spot spot : spots) {
            int cost = 0;
            if (spot.cost < 0) {
                cost = field.cost(spot.index);
                // Not down from above: that block would stand where the crystal goes
                if (cost == 0 || field.passes(spot.index, spot.index + field.size * field.size)) continue;
            }
            ranked.add(new Spot(spot.base, spot.index, cost, spot.bound - cost * obsidianCost.get()));
        }
        ranked.sort(Comparator.comparingDouble(Spot::bound).reversed());

        Spot best = null;
        double bestScore = Double.NEGATIVE_INFINITY;
        int checked = 0;
        for (Spot spot : ranked) {
            // The rest can't be better even with nothing in the way
            if (spot.bound <= bestScore || checked++ >= MAX_CHECKED) break;
            double worth = score(Vec3d.ofBottomCenter(spot.base.up()), spot.base, ahead);
            if (worth <= 0) continue;
            double score = worth - spot.cost * obsidianCost.get();
            if (score > bestScore) {
                best = spot;
                bestScore = score;
            }
        }
        if (best == null) return null;
        if (best.cost == 0) return new Plan(best.base, null, false);
        int first = field.first(best.index);
        int size = field.size;
        return new Plan(best.base, corner.add(first % size, first / (size * size), first / size % size), inAir);
    }

    private static boolean free(Box box, List<Box> taken) {
        for (Box other : taken) if (box.intersects(other)) return false;
        return true;
    }

    /** From the eyes, after this tick's move, to the nearest point of the box. */
    private double distance(Box box) {
        return Math.sqrt(box.squaredMagnitude(eyes));
    }

    /** A click on the block beside {@code pos} that puts a new one there. */
    private BlockHitResult buildHit(BlockPos pos) {
        BlockHitResult best = null;
        double bestDistance = Double.MAX_VALUE;
        for (Direction side : Direction.values()) {
            BlockPos beside = pos.offset(side);
            BlockState state = mc.world.getBlockState(beside);
            if (state.isReplaceable() || BlockUtils.isClickable(state.getBlock())) continue;
            BlockHitResult hit = face(beside, side.getOpposite());
            double distance = eyes.distanceTo(hit.getPos()) + (facesEyes(hit) ? 0 : 100);
            if (distance < bestDistance) {
                best = hit;
                bestDistance = distance;
            }
        }
        return best != null ? best : new BlockHitResult(Vec3d.ofCenter(pos), Direction.UP, pos, false);
    }

    /** A click on the block itself, on a side we can see. */
    private BlockHitResult faceHit(BlockPos pos) {
        BlockHitResult best = null;
        double bestDistance = Double.MAX_VALUE;
        for (Direction side : Direction.values()) {
            BlockHitResult hit = face(pos, side);
            double distance = eyes.distanceTo(hit.getPos()) + (facesEyes(hit) ? 0 : 100)
                + (mc.world.getBlockState(pos.offset(side)).isReplaceable() ? 0 : 50);
            if (distance < bestDistance) {
                best = hit;
                bestDistance = distance;
            }
        }
        return best;
    }

    private static BlockHitResult face(BlockPos pos, Direction side) {
        return new BlockHitResult(Vec3d.ofCenter(pos).offset(side, 0.5), side, pos, false);
    }

    private boolean facesEyes(BlockHitResult hit) {
        return eyes.subtract(hit.getPos()).dotProduct(Vec3d.of(hit.getSide().getVector())) > 0;
    }

    // ---- Sword ----

    private boolean inSwordRange() {
        return distance(target.getBoundingBox()) <= swordRange.get();
    }

    /** The hotbar's weapon that does the most to the wither a second. */
    private Weapon findWeapon() {
        Weapon best = null;
        double bestRate = 0;
        for (int slot = 0; slot < 9; slot++) {
            ItemStack stack = mc.player.getInventory().getStack(slot);
            boolean sword = stack.isIn(ItemTags.SWORDS);
            if (!sword && !stack.isIn(ItemTags.AXES)) continue;
            if (stack.isDamageable() && stack.getMaxDamage() - stack.getDamage() < minDurability.get()) continue;
            float damage = DamageUtils.getAttackDamage(mc.player, target, stack);
            double rate = damage * (sword ? 1.6 : 1);
            if (rate > bestRate) {
                best = new Weapon(slot, damage);
                bestRate = rate;
            }
        }
        return best;
    }

    private void attackWithSword(Weapon weapon) {
        if (mc.player.getInventory().selectedSlot != weapon.slot) {
            if (!InventoryLock.claim(this, InventoryLock.WORK)) return;
            if (slotBefore < 0) slotBefore = mc.player.getInventory().selectedSlot;
            // Kept in hand between the hits: switching starts the swing over
            InvUtils.swap(weapon.slot, false);
            return;
        }
        if (slotBefore < 0) slotBefore = weapon.slot;
        if (mc.player.getAttackCooldownProgress(0.5f) < 1 || !targetHurtable()) return;
        WitherEntity wither = target;
        long hitBefore = lastHit;
        onHit();
        act(wither.getBoundingBox().getCenter(), wither.getBoundingBox(), swordRange.get(), () -> {
            mc.interactionManager.attackEntity(mc.player, wither);
            mc.player.swingHand(Hand.MAIN_HAND);
        }, () -> lastHit = hitBefore);
    }

    private void putSwordAway() {
        if (slotBefore < 0) return;
        if (slotBefore != mc.player.getInventory().selectedSlot) {
            if (!InventoryLock.claim(this, InventoryLock.WORK)) return;
            InvUtils.swap(slotBefore, false);
        }
        slotBefore = -1;
    }

    // ---- Doing it ----

    /** Turns to it and does it, unless this tick's move took us too far from it: then {@code missed} takes back what was noted. */
    private void act(Vec3d look, Box box, double range, Runnable action, Runnable missed) {
        Runnable checked = () -> {
            if (box.squaredMagnitude(mc.player.getEyePos()) > (range + SLACK) * (range + SLACK)) missed.run();
            else action.run();
        };
        if (rotate.get()) Rotations.rotate(Rotations.getYaw(look), Rotations.getPitch(look), 50, checked);
        else checked.run();
    }

    private void placeWith(FindItemResult item, BlockHitResult hit) {
        if (item.isOffhand()) {
            BlockUtils.interact(hit, Hand.OFF_HAND, true);
            return;
        }
        int before = mc.player.getInventory().selectedSlot;
        InvUtils.swap(item.slot(), false);
        BlockUtils.interact(hit, Hand.MAIN_HAND, true);
        InvUtils.swap(before, false);
    }

    /** @return whether it clicked, so the rest waits for the next tick */
    private boolean refill(Item item) {
        if (InvUtils.testInHotbar(item)) return false;
        if (mc.player.currentScreenHandler != mc.player.playerScreenHandler || !mc.player.currentScreenHandler.getCursorStack().isEmpty()) return false;
        FindItemResult stored = InvUtils.find(stack -> stack.isOf(item), 9, 35);
        if (!stored.found()) return false;
        for (int slot = 0; slot < 9; slot++) {
            if (!mc.player.getInventory().getStack(slot).isEmpty()) continue;
            if (!InventoryLock.claim(this, InventoryLock.WORK)) return false;
            InvUtils.move().from(stored.slot()).toHotbar(slot);
            return true;
        }
        return false;
    }

    // ---- Highlight ----

    @EventHandler
    private void onRender3D(Render3DEvent event) {
        if (!highlight.get() || mc.world == null || world != mc.world) return;
        for (WitherEntity wither : withers) {
            Vec3d shift = wither.getLerpedPos(event.tickDelta).subtract(wither.getPos());
            SettingColor line = wither == target ? targetColor.get() : color.get();
            event.renderer.box(wither.getBoundingBox().offset(shift), line, line, ShapeMode.Lines, 0);
        }
    }

    @EventHandler
    private void onRender2D(Render2DEvent event) {
        if (!highlight.get() || mc.player == null || mc.world == null || world != mc.world) return;
        for (WitherEntity wither : withers) {
            Vec3d pos = wither.getLerpedPos(event.tickDelta);
            Vector3d at = new Vector3d(pos.x, pos.y + wither.getHeight() + 0.6, pos.z);
            if (!NametagUtils.to2D(at, textScale.get())) continue;
            int charging = wither.getInvulnerableTimer();
            String text = charging > 0
                ? "Charging %.1f s, %d m".formatted(charging / 20.0, Math.round(mc.player.distanceTo(wither)))
                : "%d HP, %d m".formatted(Math.round(wither.getHealth()), Math.round(mc.player.distanceTo(wither)));
            NametagUtils.begin(at);
            TextRenderer font = TextRenderer.get();
            font.begin(1, false, true);
            font.render(text, -font.getWidth(text) / 2, -font.getHeight(), wither == target ? targetColor.get() : color.get(), true);
            font.end();
            NametagUtils.end();
        }
    }
}
