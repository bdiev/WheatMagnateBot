package dev.onfocus.addon.modules;

import dev.onfocus.addon.OnFocusAddon;
import meteordevelopment.meteorclient.MeteorClient;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.nbt.NbtCompound;

/**
 * XaeroPlus forgets a chunk its "Delete Highlights" is used on, so Palette NewChunks checks it again
 * the next time the server sends it, and the red square is back. With this on, the red chunks go to
 * XaeroPlus' own list of chunks it checked and found not new: that one isn't drawn, is kept on disk
 * for every server and dimension, and its chunks aren't checked again.
 * <p>
 * The work is done in {@link dev.onfocus.addon.mixin.xaeroplus.ChunkHighlightSavingCacheMixin}.
 * On until it's turned off.
 */
public class XaeroDelete extends Module {
    /** Whether the saved modules had this one: then it stays as it was left. */
    private boolean saved;

    public XaeroDelete() {
        super(OnFocusAddon.TRAVEL, "xaero-delete", "XaeroPlus' Delete Highlights removes the red Palette NewChunks squares for good: they don't come back when the chunks load again. To have them checked again, turn this off and delete them once more.");
        MeteorClient.EVENT_BUS.subscribe(new FirstStart());
    }

    public static boolean deletesForGood() {
        Modules modules = Modules.get();
        return modules != null && modules.isActive(XaeroDelete.class);
    }

    @Override
    public Module fromTag(NbtCompound tag) {
        saved = true;
        return super.fromTag(tag);
    }

    /** Turned on once the saved modules are loaded: before that, loading them would turn it off. */
    private class FirstStart {
        @EventHandler
        private void onTick(TickEvent.Post event) {
            MeteorClient.EVENT_BUS.unsubscribe(this);
            if (!saved && !isActive()) toggle();
            saved = true;
        }
    }
}
