package dev.onfocus.addon.modules;

import dev.onfocus.addon.OnFocusAddon;
import meteordevelopment.meteorclient.gui.GuiTheme;
import meteordevelopment.meteorclient.gui.widgets.WWidget;
import meteordevelopment.meteorclient.gui.widgets.containers.WTable;
import meteordevelopment.meteorclient.gui.widgets.containers.WVerticalList;
import meteordevelopment.meteorclient.gui.widgets.input.WIntEdit;
import meteordevelopment.meteorclient.gui.widgets.input.WTextBox;
import meteordevelopment.meteorclient.gui.widgets.pressable.WButton;
import meteordevelopment.meteorclient.gui.widgets.pressable.WMinus;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.meteorclient.utils.Utils;
import net.minecraft.entity.Entity;
import net.minecraft.entity.player.PlayerEntity;
import net.minecraft.nbt.NbtCompound;
import net.minecraft.nbt.NbtElement;
import net.minecraft.nbt.NbtList;
import net.minecraft.util.math.BlockPos;

import java.util.ArrayList;
import java.util.List;

/**
 * Places where Meteor's Nametags draws nothing, such as a farm with thousands of dropped items.
 * What counts is where the entity is, not the player, so a farm stays quiet seen from outside too.
 * NametagsMixin takes the entities out of the module's list before it sorts and draws them.
 */
public class NametagZones extends Module {
    private static final int MAX_RADIUS = 512;

    private final SettingGroup sgGeneral = settings.getDefaultGroup();

    private final Setting<Integer> newRadius = sgGeneral.add(new IntSetting.Builder()
        .name("new-zone-radius")
        .description("Radius of a newly added zone, in blocks in every direction, up and down included. Each zone's own radius can be changed in the list below.")
        .defaultValue(64)
        .range(1, MAX_RADIUS)
        .sliderRange(8, 256)
        .build()
    );

    private final Setting<Boolean> showPlayers = sgGeneral.add(new BoolSetting.Builder()
        .name("show-players")
        .description("Keep the nametags of players inside the zones.")
        .defaultValue(false)
        .build()
    );

    private final List<Zone> zones = new ArrayList<>();

    public NametagZones() {
        super(OnFocusAddon.CATEGORY, "nametag-zones", "Hides Meteor's nametags of everything inside the zones you add, for example at a farm full of dropped items.");
    }

    /** Takes out of the list everything that is inside a zone of this server and dimension. */
    public void removeHidden(List<Entity> entities) {
        if (!isActive() || zones.isEmpty() || entities.isEmpty() || mc.world == null) return;

        String server = Utils.getWorldName();
        String dimension = dimension();
        List<Zone> here = new ArrayList<>();
        for (Zone zone : zones) {
            if (zone.server.equals(server) && zone.dimension.equals(dimension)) here.add(zone);
        }
        if (here.isEmpty()) return;

        boolean keepPlayers = showPlayers.get();
        entities.removeIf(entity -> {
            if (keepPlayers && entity instanceof PlayerEntity) return false;
            for (Zone zone : here) {
                if (zone.contains(entity)) return true;
            }
            return false;
        });
    }

    @Override
    public WWidget getWidget(GuiTheme theme) {
        WVerticalList list = theme.verticalList();
        list.add(theme.horizontalSeparator("Zones")).expandX();
        WTable table = list.add(theme.table()).expandX().widget();
        fillZones(theme, table);

        WButton add = list.add(theme.button("Add zone around me")).expandX().widget();
        add.action = () -> {
            addZoneHere();
            fillZones(theme, table);
        };
        return list;
    }

    /** A row per zone: its name, where it is, its radius and a button to delete it. */
    private void fillZones(GuiTheme theme, WTable table) {
        table.clear();
        if (zones.isEmpty()) {
            table.add(theme.label("None yet - stand in the middle of the farm and add one."));
            return;
        }

        for (Zone zone : zones) {
            WTextBox name = table.add(theme.textBox(zone.name, "Name")).minWidth(120).expandCellX().widget();
            name.action = () -> zone.name = name.get();

            String dimension = zone.dimension.substring(zone.dimension.indexOf(':') + 1);
            table.add(theme.label(zone.center.toShortString() + " · " + dimension + " · " + zone.server));

            table.add(theme.label("Radius"));
            WIntEdit radius = table.add(theme.intEdit(zone.radius, 1, MAX_RADIUS, true)).widget();
            radius.action = () -> zone.radius = radius.get();

            WMinus delete = table.add(theme.minus()).widget();
            delete.action = () -> {
                zones.remove(zone);
                Modules.get().save();
                fillZones(theme, table);
            };
            table.row();
        }
    }

    private void addZoneHere() {
        if (mc.player == null || mc.world == null) {
            error("Join a world first - there's no position to save.");
            return;
        }

        zones.add(new Zone("Zone " + (zones.size() + 1), Utils.getWorldName(), dimension(), mc.player.getBlockPos(), newRadius.get()));
        // A zone does nothing while the module is off
        if (!isActive()) toggle();
        Modules.get().save();
    }

    private String dimension() {
        return mc.world.getRegistryKey().getValue().toString();
    }

    @Override
    public NbtCompound toTag() {
        NbtCompound tag = super.toTag();
        if (tag == null) return null;

        NbtList list = new NbtList();
        for (Zone zone : zones) {
            NbtCompound zoneTag = new NbtCompound();
            zoneTag.putString("name", zone.name);
            zoneTag.putString("server", zone.server);
            zoneTag.putString("dimension", zone.dimension);
            zoneTag.putInt("x", zone.center.getX());
            zoneTag.putInt("y", zone.center.getY());
            zoneTag.putInt("z", zone.center.getZ());
            zoneTag.putInt("radius", zone.radius);
            list.add(zoneTag);
        }
        tag.put("zones", list);
        return tag;
    }

    @Override
    public NametagZones fromTag(NbtCompound tag) {
        zones.clear();
        NbtList list = tag.getList("zones", NbtElement.COMPOUND_TYPE);
        for (int i = 0; i < list.size(); i++) {
            NbtCompound zoneTag = list.getCompound(i);
            BlockPos center = new BlockPos(zoneTag.getInt("x"), zoneTag.getInt("y"), zoneTag.getInt("z"));
            zones.add(new Zone(zoneTag.getString("name"), zoneTag.getString("server"), zoneTag.getString("dimension"), center, zoneTag.getInt("radius")));
        }

        super.fromTag(tag);
        return this;
    }

    private static final class Zone {
        private String name;
        private final String server;
        private final String dimension;
        private final BlockPos center;
        private int radius;

        private Zone(String name, String server, String dimension, BlockPos center, int radius) {
            this.name = name;
            this.server = server;
            this.dimension = dimension;
            this.center = center;
            this.radius = radius;
        }

        private boolean contains(Entity entity) {
            return Math.abs(entity.getX() - center.getX() - 0.5) <= radius
                && Math.abs(entity.getY() - center.getY()) <= radius
                && Math.abs(entity.getZ() - center.getZ() - 0.5) <= radius;
        }
    }
}
