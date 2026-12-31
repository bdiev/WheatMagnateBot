package dev.onfocus.addon.modules;

import dev.onfocus.addon.ModuleLog;
import dev.onfocus.addon.OnFocusAddon;
import dev.onfocus.addon.hud.HudData;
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

import java.util.EnumMap;
import java.util.Map;

/**
 * Shows what must not be missed - work that ended or can't go on, the last totem, a worn out elytra -
 * as a pop-up with a sound. The chat line stays either way. Routine progress can be kept out of the chat.
 */
public class Notices extends Module {
    private static final ModuleLog FILE_LOG = new ModuleLog("notices", "Notices");

    /** What a pop-up is about; each has a switch of its own. */
    public enum Kind {
        LowTotems("low-totems", "Few totems left, or none. How many counts as few is set in Auto Totem+."),
        LastTotem("last-totem", "The last totem popped. Only with the low totems warning of Auto Totem+ off, which tells it otherwise."),
        LastElytra("last-elytra", "The last elytra is running out: time to land."),
        WornElytra("worn-elytra", "The elytra is worn out and there is no spare."),
        WorkDone("work-done", "Work is finished: maps drawn or copied, blocks placed."),
        WorkStuck("work-stuck", "Work can't go on without you."),
        MapSharing("map-sharing", "Area Explorer took over the other PC's map while you were in the main menu.");

        private final String name, description;

        Kind(String name, String description) {
            this.name = name;
            this.description = description;
        }
    }

    private final SettingGroup sgGeneral = settings.getDefaultGroup();
    private final SettingGroup sgKinds = settings.createGroup("Pop-ups");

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

    private final Map<Kind, Setting<Boolean>> kinds = new EnumMap<>(Kind.class);

    private boolean introduced;

    public Notices() {
        super(OnFocusAddon.MISC, "important-notices", "Pops up what must not be missed: work that is over or stuck, the last totem, a worn out elytra.");
        for (Kind kind : Kind.values()) {
            kinds.put(kind, sgKinds.add(new BoolSetting.Builder()
                .name(kind.name).description(kind.description + " Off: no pop-up, the chat line and the module's own alarm stay.")
                .defaultValue(true).build()));
        }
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
        show(from, Kind.WorkDone, text, Theme.ACCENT, true);
    }

    /** The work can't go on without the player. */
    public static void stuck(Module from, String text) {
        show(from, Kind.WorkStuck, text, Theme.WARNING, true);
    }

    /** The player is in danger. The caller plays its own alarm. */
    public static void danger(Module from, Kind kind, String text) {
        show(from, kind, text, Theme.DANGER, false);
    }

    /** Whether pop-ups of this kind are wanted. */
    static boolean wanted(Kind kind) {
        Notices notices = Modules.get().get(Notices.class);
        return notices != null && notices.isActive() && notices.kinds.get(kind).get();
    }

    private static void show(Module from, Kind kind, String text, int color, boolean withSound) {
        Notices notices = Modules.get().get(Notices.class);
        // One switched off isn't listed in the HUD either
        if (notices != null && !notices.kinds.get(kind).get()) return;
        HudData.noticed(from.title, ModuleLog.plain(text), color);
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
