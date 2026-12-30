package dev.onfocus.addon;

import com.mojang.logging.LogUtils;
import dev.onfocus.addon.commands.CopyCoordsCommand;
import dev.onfocus.addon.commands.LootMarkersCommand;
import dev.onfocus.addon.commands.MapPainterCommand;
import dev.onfocus.addon.commands.MicrosoftLoginCommand;
import dev.onfocus.addon.commands.PearlLoadCommand;
import dev.onfocus.addon.commands.RegroupMarkersCommand;
import dev.onfocus.addon.modules.AreaExplorer;
import dev.onfocus.addon.modules.AutoEat;
import dev.onfocus.addon.modules.AutoMend;
import dev.onfocus.addon.modules.AutoSignDate;
import dev.onfocus.addon.modules.AutoSponge;
import dev.onfocus.addon.modules.AutoStripper;
import dev.onfocus.addon.modules.AutoTotem;
import dev.onfocus.addon.modules.CustomBlockEsp;
import dev.onfocus.addon.modules.DeathMessageBlocker;
import dev.onfocus.addon.modules.ElytraControl;
import dev.onfocus.addon.modules.ElytraKeeper;
import dev.onfocus.addon.modules.EzBundles;
import dev.onfocus.addon.modules.FastBreak;
import dev.onfocus.addon.modules.HudHider;
import dev.onfocus.addon.modules.JoinLeaveMessages;
import dev.onfocus.addon.modules.MapArtBulkCopier;
import dev.onfocus.addon.modules.MapArtCopier;
import dev.onfocus.addon.modules.MapArtSorter;
import dev.onfocus.addon.modules.MapPainter;
import dev.onfocus.addon.modules.MapPreview;
import dev.onfocus.addon.modules.MudMixer;
import dev.onfocus.addon.modules.NametagZones;
import dev.onfocus.addon.modules.BookBuyer;
import dev.onfocus.addon.modules.BotHandoff;
import dev.onfocus.addon.modules.PearlLoad;
import dev.onfocus.addon.modules.RandomPath;
import dev.onfocus.addon.modules.SetShulker;
import dev.onfocus.addon.modules.SchematicPrinter;
import dev.onfocus.addon.modules.SpongeDryer;
import dev.onfocus.addon.modules.ConcreteMixer;
import dev.onfocus.addon.modules.StayFocused;
import dev.onfocus.addon.modules.TrailExplorer;
import dev.onfocus.addon.modules.WhisperNotifier;
import dev.onfocus.addon.modules.WitherAura;
import dev.onfocus.addon.settings.OrderedItemListSetting;
import meteordevelopment.meteorclient.addons.MeteorAddon;
import meteordevelopment.meteorclient.commands.Commands;
import meteordevelopment.meteorclient.systems.modules.Category;
import meteordevelopment.meteorclient.systems.modules.Modules;
import org.slf4j.Logger;

public class OnFocusAddon extends MeteorAddon {
    public static final Logger LOG = LogUtils.getLogger();
    public static final Category CATEGORY = new Category("bdiev_");

    @Override
    public void onInitialize() {
        LOG.info("Initializing OnFocus addon");

        OrderedItemListSetting.registerWidget();
        meteordevelopment.meteorclient.MeteorClient.EVENT_BUS.subscribe(new CursorGuard());
        InventoryLock.init();

        Modules.get().add(new StayFocused());
        Modules.get().add(new AutoStripper());
        Modules.get().add(new CustomBlockEsp());
        Modules.get().add(new DeathMessageBlocker());
        Modules.get().add(new RandomPath());
        Modules.get().add(new TrailExplorer());
        Modules.get().add(new WhisperNotifier());
        Modules.get().add(new PearlLoad());
        Modules.get().add(new BookBuyer());
        Modules.get().add(new AutoMend());
        Modules.get().add(new AutoEat());
        Modules.get().add(new JoinLeaveMessages());
        Modules.get().add(new AreaExplorer());
        Modules.get().add(new ElytraKeeper());
        Modules.get().add(new ElytraControl());
        Modules.get().add(new AutoSignDate());
        Modules.get().add(new MapArtCopier());
        Modules.get().add(new MapArtBulkCopier());
        Modules.get().add(new MapArtSorter());
        Modules.get().add(new MapPreview());
        Modules.get().add(new EzBundles());
        Modules.get().add(new MapPainter());
        Modules.get().add(new SchematicPrinter());
        Modules.get().add(new SpongeDryer());
        Modules.get().add(new AutoSponge());
        Modules.get().add(new ConcreteMixer());
        Modules.get().add(new MudMixer());
        Modules.get().add(new FastBreak());
        Modules.get().add(new HudHider());
        Modules.get().add(new NametagZones());
        Modules.get().add(new AutoTotem());
        Modules.get().add(new WitherAura());
        // Always on: its toggle only turns it on, so a saved "off" can't turn it off either
        SetShulker setShulker = new SetShulker();
        Modules.get().add(setShulker);
        setShulker.toggle();
        BotHandoff botHandoff = new BotHandoff();
        Modules.get().add(botHandoff);
        botHandoff.toggle();

        Commands.add(new RegroupMarkersCommand());
        Commands.add(new LootMarkersCommand());
        Commands.add(new MicrosoftLoginCommand());
        Commands.add(new MapPainterCommand());
        Commands.add(new PearlLoadCommand());
        Commands.add(new CopyCoordsCommand());
    }

    @Override
    public void onRegisterCategories() {
        Modules.registerCategory(CATEGORY);
    }

    @Override
    public String getPackage() {
        return "dev.onfocus.addon";
    }
}
