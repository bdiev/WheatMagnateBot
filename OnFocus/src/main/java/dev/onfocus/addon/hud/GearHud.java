package dev.onfocus.addon.hud;

import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;
import net.minecraft.entity.EquipmentSlot;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;

import java.util.ArrayList;
import java.util.List;

/** Worn armor and held tools with their durability. */
public class GearHud extends CardHud {
    public static final HudElementInfo<GearHud> INFO = new HudElementInfo<>(GROUP, "gear", "The durability of what you wear and hold, with a warning before it breaks.", GearHud::new);

    private final Setting<Integer> warnAt = sgGeneral.add(new IntSetting.Builder()
        .name("warn-at").description("Durability in percent at which a piece turns yellow; at half of it red.")
        .defaultValue(25).range(0, 100).sliderRange(0, 100).build());
    private final Setting<Boolean> hands = sgGeneral.add(new BoolSetting.Builder()
        .name("hands").description("Shows the items in both hands too.")
        .defaultValue(true).build());
    private final Setting<Boolean> points = sgGeneral.add(new BoolSetting.Builder()
        .name("points").description("Shows the durability points left in place of percent.")
        .defaultValue(false).build());
    private final Setting<Boolean> onlyWorn = sgGeneral.add(new BoolSetting.Builder()
        .name("only-worn-out").description("Shows only the pieces that need repair.")
        .defaultValue(false).build());

    public GearHud() {
        super(INFO);
    }

    @Override
    protected List<Card> cards() {
        List<Row> rows = new ArrayList<>();
        for (EquipmentSlot slot : new EquipmentSlot[]{EquipmentSlot.HEAD, EquipmentSlot.CHEST, EquipmentSlot.LEGS, EquipmentSlot.FEET, EquipmentSlot.MAINHAND, EquipmentSlot.OFFHAND}) {
            ItemStack stack = mc.player.getEquippedStack(slot);
            if (!stack.isDamageable() || !hands.get() && !slot.isArmorSlot()) continue;
            int left = stack.getMaxDamage() - stack.getDamage();
            double part = (double) left / stack.getMaxDamage();
            boolean worn = part * 100 <= warnAt.get();
            if (onlyWorn.get() && !worn) continue;
            rows.add(new Row(stack, stack.getItem().getName().getString(), points.get() ? String.valueOf(left) : Math.round(part * 100) + "%",
                part * 200 <= warnAt.get() ? DANGER : worn ? WARNING : null, part, null));
        }
        return rows.isEmpty() ? List.of() : List.of(new Card("Gear", "", rows));
    }

    @Override
    protected List<Card> sample() {
        return List.of(new Card("Gear", "", List.of(new Row(Items.NETHERITE_HELMET.getDefaultStack(), "Netherite Helmet", "91%", null, 0.91, null),
            new Row(Items.NETHERITE_CHESTPLATE.getDefaultStack(), "Netherite Chestplate", "22%", WARNING, 0.22, null), new Row(Items.NETHERITE_PICKAXE.getDefaultStack(), "Netherite Pickaxe", "64%", null, 0.64, null))));
    }
}
