package dev.onfocus.addon.hud;

import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.systems.friends.Friends;
import meteordevelopment.meteorclient.systems.hud.HudElementInfo;
import net.minecraft.client.network.AbstractClientPlayerEntity;
import net.minecraft.item.Items;
import net.minecraft.util.math.Vec3d;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;

/** Who is near, nearest first. */
public class PlayersHud extends CardHud {
    public static final HudElementInfo<PlayersHud> INFO = new HudElementInfo<>(GROUP, "players", "The players around you: how far, which way, their health and what they hold.", PlayersHud::new);

    private final Setting<Integer> most = sgGeneral.add(new IntSetting.Builder()
        .name("most").description("The most players to list.")
        .defaultValue(6).range(1, 30).sliderRange(1, 30).build());
    private final Setting<Boolean> health = sgGeneral.add(new BoolSetting.Builder()
        .name("health").description("Shows their health.")
        .defaultValue(true).build());
    private final Setting<Boolean> held = sgGeneral.add(new BoolSetting.Builder()
        .name("held-item").description("Shows what they hold.")
        .defaultValue(true).build());
    private final Setting<Boolean> hideFriends = sgGeneral.add(new BoolSetting.Builder()
        .name("hide-friends").description("Leaves your friends out.")
        .defaultValue(false).build());

    public PlayersHud() {
        super(INFO);
    }

    @Override
    protected List<Card> cards() {
        List<AbstractClientPlayerEntity> near = new ArrayList<>();
        for (AbstractClientPlayerEntity player : mc.world.getPlayers()) {
            if (player != mc.player && !player.isSpectator() && !(hideFriends.get() && Friends.get().isFriend(player))) near.add(player);
        }
        if (near.isEmpty()) return List.of();
        near.sort(Comparator.comparingDouble(player -> player.distanceTo(mc.player)));
        List<Row> rows = new ArrayList<>();
        for (AbstractClientPlayerEntity player : near.subList(0, Math.min(most.get(), near.size()))) {
            String about = (health.get() ? Math.round(player.getHealth() + player.getAbsorptionAmount()) + " HP · " : "") + blocks(player.distanceTo(mc.player));
            rows.add(new Row(held.get() ? player.getMainHandStack() : null, player.getGameProfile().getName(), about, Friends.get().isFriend(player) ? accent() : WARNING, -1, player.getPos()));
        }
        return List.of(new Card("Players", String.valueOf(near.size()), rows));
    }

    @Override
    protected List<Card> sample() {
        Vec3d ahead = mc.player == null ? null : mc.player.getPos().add(30, 0, 20);
        return List.of(new Card("Players", "2", List.of(new Row(Items.NETHERITE_SWORD.getDefaultStack(), "Stranger", "20 HP · 36m", WARNING, -1, ahead),
            new Row(Items.END_CRYSTAL.getDefaultStack(), "Friend", "36 HP · 80m", accent(), -1, ahead))));
    }
}
