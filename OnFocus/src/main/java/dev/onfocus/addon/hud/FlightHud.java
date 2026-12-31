package dev.onfocus.addon.hud;

import dev.onfocus.addon.modules.ElytraControl;
import dev.onfocus.addon.modules.ElytraKeeper;
import dev.onfocus.addon.work.Hands;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.systems.modules.world.Timer;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.util.math.Vec3d;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Everything about the flight in one place. */
public class FlightHud extends CardHud {
    public static final HudElementInfo<FlightHud> INFO = new HudElementInfo<>(GROUP, "flight", "Elytra flight: speed, height, how long the elytras last and the fireworks left.", FlightHud::new);

    private final Setting<Boolean> onlyGliding = sgGeneral.add(new BoolSetting.Builder()
        .name("only-gliding").description("Shows the card only in the air, not whenever an elytra is worn.")
        .defaultValue(false).build());
    private final Setting<Boolean> kmh = sgGeneral.add(new BoolSetting.Builder()
        .name("kilometres-per-hour").description("Shows the speed in km/h in place of blocks a second.")
        .defaultValue(false).build());
    private final Setting<Boolean> showHeight = sgGeneral.add(new BoolSetting.Builder()
        .name("height").description("Shows the height, and how far the ground is below you.")
        .defaultValue(true).build());
    private final Setting<Boolean> showWear = sgGeneral.add(new BoolSetting.Builder()
        .name("elytra").description("Shows the durability of the worn elytra and how long it lasts. With Elytra Keeper on the spares count too.")
        .defaultValue(true).build());
    private final Setting<Boolean> showFireworks = sgGeneral.add(new BoolSetting.Builder()
        .name("fireworks").description("Shows the fireworks you carry.")
        .defaultValue(true).build());

    private Vec3d last;
    private double speed;

    public FlightHud() {
        super(INFO);
    }

    @Override
    protected List<Card> cards() {
        // Measured from the way made: the velocity isn't true with an elytra fly module on
        Vec3d now = mc.player.getPos();
        double moved = last == null ? 0 : now.distanceTo(last) * 20 * Math.max(Modules.get().get(Timer.class).getMultiplier(), Modules.get().get(ElytraControl.class).boost());
        last = now;
        speed = moved > 400 ? 0 : speed + (moved - speed) * 0.2;

        ItemStack chest = mc.player.getEquippedStack(EquipmentSlot.CHEST);
        if (!chest.isOf(Items.ELYTRA) || onlyGliding.get() && !mc.player.isGliding()) return List.of();

        List<Row> rows = new ArrayList<>();
        if (showHeight.get()) {
            int ground = mc.world.getTopY(net.minecraft.world.Heightmap.Type.MOTION_BLOCKING, mc.player.getBlockX(), mc.player.getBlockZ());
            int above = mc.player.getBlockY() - ground;
            rows.add(Row.of("Height", "Y " + mc.player.getBlockY() + (above > 0 && ground > mc.world.getBottomY() ? " · " + above + " above ground" : ""), null));
        }
        if (showWear.get()) {
            double part = chest.getMaxDamage() <= 0 ? 1 : 1 - (double) chest.getDamage() / chest.getMaxDamage();
            int seconds = chest.isDamageable() ? Modules.get().get(ElytraKeeper.class).flightSecondsLeft() : Integer.MAX_VALUE;
            String lasts = seconds == Integer.MAX_VALUE || seconds < 0 ? "" : " · " + time(seconds);
            rows.add(new Row(chest, "Elytra", Math.round(part * 100) + "%" + lasts, part < 0.1 ? DANGER : part < 0.25 ? WARNING : null, part, null));
        }
        if (showFireworks.get()) {
            int count = Hands.count(stack -> stack.isOf(Items.FIREWORK_ROCKET));
            rows.add(new Row(Items.FIREWORK_ROCKET.getDefaultStack(), "Fireworks", String.valueOf(count), count == 0 ? DANGER : count < 16 ? WARNING : null, -1, null));
        }
        return List.of(new Card("Flight", speedText(speed), rows));
    }

    private String speedText(double blocks) {
        return kmh.get() ? Math.round(blocks * 3.6) + " km/h" : String.format(Locale.ROOT, "%.1f b/s", blocks);
    }

    @Override
    protected List<Card> sample() {
        return List.of(new Card("Flight", speedText(61), List.of(Row.of("Height", "Y 322 · 250 above ground", null),
            new Row(Items.ELYTRA.getDefaultStack(), "Elytra", "82% · 24m 10s", null, 0.82, null), new Row(Items.FIREWORK_ROCKET.getDefaultStack(), "Fireworks", "128", null, -1, null))));
    }
}
