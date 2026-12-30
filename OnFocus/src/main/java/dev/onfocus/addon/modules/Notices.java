package dev.onfocus.addon.modules;

import dev.onfocus.addon.ModuleLog;
import dev.onfocus.addon.OnFocusAddon;
import dev.onfocus.addon.hud.HudHiding;
import dev.onfocus.addon.ui.NoticeToast;
import dev.onfocus.addon.ui.Theme;
import meteordevelopment.meteorclient.MeteorClient;
import meteordevelopment.meteorclient.events.game.GameJoinedEvent;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.DoubleSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.nbt.NbtCompound;
import net.minecraft.client.sound.PositionedSoundInstance;
import net.minecraft.sound.SoundEvents;

/**
 * Shows what must not be missed - work that ended or can't go on, the last totem, a worn out elytra -
 * as a pop-up with a sound. The chat line stays either way. Routine progress can be kept out of the chat.
 */
public class Notices extends Module {
    private static final ModuleLog FILE_LOG = new ModuleLog("notices", "Notices");

    private final SettingGroup sgGeneral = settings.getDefaultGroup();

    private final Setting<Integer> seconds = sgGeneral.add(new IntSetting.Builder()
        .name("seconds").description("How long a pop-up stays on screen.")
        .defaultValue(6).range(2, 30).sliderRange(2, 15).build());
    private final Setting<Boolean> sound = sgGeneral.add(new BoolSetting.Builder()
        .name("sound").description("Plays a sound with the pop-up. Alarms with a sound of their own (totems, elytras) don't get a second one.")
        .defaultValue(true).build());
    private final Setting<Double> volume = sgGeneral.add(new DoubleSetting.Builder()
        .name("volume").description("How loud the sound is.")
        .defaultValue(0.7).range(0, 1).sliderRange(0, 1).visible(sound::get).build());
    private final Setting<Boolean> quietProgress = sgGeneral.add(new BoolSetting.Builder()
        .name("quiet-progress").description("Keeps routine progress (a map drawn, an elytra swapped, a book bought) out of the chat. It is written to onfocus/logs/notices.log either way.")
        .defaultValue(false).build());

    private boolean introduced;

    public Notices() {
        super(OnFocusAddon.MISC, "important-notices", "Pops up what must not be missed: work that is over or stuck, the last totem, a worn out elytra.");
        // Listens while the module is off too
        MeteorClient.EVENT_BUS.subscribe(new FirstJoin());
    }

    /** Meteor starts a module it has no saved state of turned off: this one is turned on once, and then it's up to the player. */
    private class FirstJoin {
        @EventHandler
        private void onJoined(GameJoinedEvent event) {
            if (introduced) return;
            introduced = true;
            if (!isActive()) toggle();
        }
    }

    @Override
    public NbtCompound toTag() {
        NbtCompound tag = super.toTag();
        if (tag != null) tag.putBoolean("introduced", introduced);
        return tag;
    }

    @Override
    public Module fromTag(NbtCompound tag) {
        introduced = tag.getBoolean("introduced");
        return super.fromTag(tag);
    }

    /** The work is over as it should be. */
    public static void done(Module from, String text) {
        show(from, text, Theme.ACCENT, true);
    }

    /** The work can't go on without the player. */
    public static void stuck(Module from, String text) {
        show(from, text, Theme.WARNING, true);
    }

    /** The player is in danger. The caller plays its own alarm. */
    public static void danger(Module from, String text) {
        show(from, text, Theme.DANGER, false);
    }

    private static void show(Module from, String text, int color, boolean withSound) {
        Notices notices = Modules.get().get(Notices.class);
        if (notices == null || !notices.isActive() || HudHiding.hiding()) return;
        notices.mc.getToastManager().add(new NoticeToast(notices.mc.textRenderer, from.title, ModuleLog.plain(text), color, notices.seconds.get() * 1000L));
        if (withSound && notices.sound.get()) {
            float pitch = color == Theme.ACCENT ? 1.4f : 0.8f;
            notices.mc.getSoundManager().play(PositionedSoundInstance.master(SoundEvents.BLOCK_NOTE_BLOCK_CHIME.value(), pitch, notices.volume.get().floatValue()));
        }
    }

    /** Progress nobody has to act on: to the chat, unless the player keeps it quiet. */
    public static void progress(Module from, String text, Object... args) {
        Notices notices = Modules.get().get(Notices.class);
        FILE_LOG.info(from.title + ": " + text.formatted(args));
        if (notices == null || !notices.isActive() || !notices.quietProgress.get()) from.info(text, args);
    }
}
