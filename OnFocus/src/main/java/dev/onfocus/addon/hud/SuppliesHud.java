package dev.onfocus.addon.hud;

import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.ItemListSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;
import meteordevelopment.meteorclient.utils.Utils;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;

import java.util.ArrayList;
import java.util.List;

/** Counts what must not run out. */
public class SuppliesHud extends CardHud {
    public static final HudElementInfo<SuppliesHud> INFO = new HudElementInfo<>(GROUP, "supplies", "The items you pick, how many are left, and which are running out.", SuppliesHud::new);

    private final Setting<List<Item>> items = sgGeneral.add(new ItemListSetting.Builder()
        .name("items").description("The items to count.")
        .defaultValue(Items.TOTEM_OF_UNDYING, Items.GOLDEN_CARROT, Items.ENCHANTED_GOLDEN_APPLE, Items.ENDER_PEARL, Items.EXPERIENCE_BOTTLE, Items.FIREWORK_ROCKET)
        .build());
    private final Setting<Integer> low = sgGeneral.add(new IntSetting.Builder()
        .name("low-stackable").description("Items that stack turn yellow at this many or fewer.")
        .defaultValue(16).range(0, 256).sliderRange(0, 256).build());
    private final Setting<Integer> lowSingle = sgGeneral.add(new IntSetting.Builder()
        .name("low-single").description("Items that do not stack (totems) turn yellow at this many or fewer.")
        .defaultValue(2).range(0, 36).sliderRange(0, 36).build());
    private final Setting<Boolean> shulkers = sgGeneral.add(new BoolSetting.Builder()
        .name("count-shulkers").description("Also tells how many are in the shulker boxes you carry.")
        .defaultValue(true).build());
    private final Setting<Boolean> hideMissing = sgGeneral.add(new BoolSetting.Builder()
        .name("hide-missing").description("Leaves out what you carry none of.")
        .defaultValue(true).build());
    private final Setting<Boolean> onlyLow = sgGeneral.add(new BoolSetting.Builder()
        .name("only-low").description("Shows only what is running out.")
        .defaultValue(false).build());

    public SuppliesHud() {
        super(INFO);
    }

    @Override
    protected List<Card> cards() {
        List<Row> rows = new ArrayList<>();
        ItemStack[] box = new ItemStack[27];
        int[] carried = new int[items.get().size()], packed = new int[carried.length];
        for (int slot = 0; slot < mc.player.getInventory().size(); slot++) {
            ItemStack stack = mc.player.getInventory().getStack(slot);
            if (stack.isEmpty()) continue;
            int at = items.get().indexOf(stack.getItem());
            if (at >= 0) carried[at] += stack.getCount();
            if (!shulkers.get() || !Utils.isShulker(stack.getItem())) continue;
            Utils.getItemsInContainerItem(stack, box);
            for (ItemStack inside : box) {
                int found = inside == null || inside.isEmpty() ? -1 : items.get().indexOf(inside.getItem());
                if (found >= 0) packed[found] += inside.getCount();
            }
        }
        for (int i = 0; i < carried.length; i++) {
            ItemStack stack = items.get().get(i).getDefaultStack();
            boolean few = carried[i] <= (stack.getMaxCount() == 1 ? lowSingle : low).get();
            if (hideMissing.get() && carried[i] + packed[i] == 0 || onlyLow.get() && !few) continue;
            String count = carried[i] + (packed[i] > 0 ? " +" + packed[i] + " packed" : "");
            rows.add(new Row(stack, stack.getName().getString(), count, carried[i] == 0 ? DANGER : few ? WARNING : null, -1, null));
        }
        return rows.isEmpty() ? List.of() : List.of(new Card("Supplies", "", rows));
    }

    @Override
    protected List<Card> sample() {
        return List.of(new Card("Supplies", "", List.of(new Row(Items.TOTEM_OF_UNDYING.getDefaultStack(), "Totem of Undying", "2", WARNING, -1, null),
            new Row(Items.GOLDEN_CARROT.getDefaultStack(), "Golden Carrot", "48 +640 packed", null, -1, null), new Row(Items.ENDER_PEARL.getDefaultStack(), "Ender Pearl", "32", null, -1, null))));
    }
}
