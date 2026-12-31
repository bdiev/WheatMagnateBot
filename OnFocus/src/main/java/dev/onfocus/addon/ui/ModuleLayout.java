package dev.onfocus.addon.ui;

import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.systems.modules.Module;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * How a module's settings are spread over the tabs of its window, and which are for fine tuning.
 * Only what is shown: the groups the settings are saved in stay as they are, so nobody loses a value.
 */
public record ModuleLayout(List<Tab> tabs, Set<String> advanced) {
    public record Tab(String title, List<Section> sections) {}

    public record Section(String title, List<Setting<?>> settings) {}

    /** Fewer settings than this fit in one page. */
    private static final int TABS_FROM = 12;

    /** Tab, then its sections: the title and the names of the settings. */
    private static final Map<String, Map<String, Map<String, String>>> TABS = new HashMap<>();
    private static final Map<String, Set<String>> ADVANCED = new HashMap<>();

    static {
        tab("area-explorer", "Area",
            "Area", "mode pattern sector-size sector-reach unfinished-sector spiral-max-radius",
            "Coverage", "use-xaero-map redraw-after-days cleanup-passes view-distance strip-overlap arrive-distance");
        tab("area-explorer", "Flight",
            "Flight", "flight-speed elytra-keeper rotation-speed hold-forward lock-pitch pitch",
            "Pausing", "bind-pauses pause-keybind",
            "Connection", "auto-reconnect reconnect-delay reconnect-attempts leave-on-totem-pop leave-on-finish");
        tab("area-explorer", "Finds",
            "Markers", "auto-markers marker-target group-sets marker-list markers-enabled marker-spacing",
            "What to mark", "mark-end-portal end-portal-color mark-nether-portal nether-portal-color mark-spawner spawner-color "
                + "mark-trial-chamber trial-chamber-color mark-ancient-city ancient-city-color mark-end-city end-city-color mark-end-gateway end-gateway-color "
                + "mark-shulker shulker-color mark-banner banner-color custom-blocks custom-blocks-color "
                + "mark-items items-color mark-pets pets-color mark-pearls pearls-color",
            "Bases", "mark-bases bases-color first-base-number base-score base-radius bases-to-file",
            "Signs and items", "save-signs signs-in-chat save-items items items-in-chat all-finds-file");
        tab("area-explorer", "Map and chat",
            "On the map", "show-on-map map-color show-sector-grid show-flown flown-color show-territories territory-color",
            "Chat", "notify chat-progress summary-minutes diagnostic-logging");
        tab("area-explorer", "Site and PC",
            "Site", "site-sync site-url site-token site-commands map-sync site-favorites nearest-favorites unstar-visited",
            "Your other PC", "share-mode share-port take-from share-secret");
        advanced("area-explorer", "view-distance strip-overlap arrive-distance rotation-speed hold-forward lock-pitch pitch marker-spacing first-base-number base-score base-radius diagnostic-logging share-port");

        tab("elytra-control", "Flight",
            "Speed", "speed packet-boost climb-speed climb-ramp acceleration-time idle-sink",
            "Control", "baritone pitch-control auto-open");
        tab("elytra-control", "Obstacles",
            "Obstacles", "wall-guard obstacle-slowdown look-ahead min-speed ground-guard");
        tab("elytra-control", "Elytra wear",
            "Durability", "durability-saver reset-interval closed-ticks closed-speed report");
        tab("elytra-control", "Server limits",
            "Setbacks", "setback-recovery setback-pause",
            "Auto speed", "auto-speed max-speed ramp back-off probe-delay",
            "Log", "logging");
        advanced("elytra-control", "look-ahead min-speed setback-pause ramp back-off probe-delay closed-ticks logging");

        advanced("fast-break", "grim updated-ncp tps-sync debug cancel-current static-outline depth-test");
        advanced("auto-totem+", "delay safe-ticks in-creative");
        advanced("wither-aura", "place-range break-range min-damage obsidian-saving place-delay sword-range text-scale");
        advanced("map-painter", "start-distance give-up-after offset-y grid-radius grid-below");
        advanced("custom-block-esp", "accurate-shape merge-blocks pitch cooldown");
        for (String module : List.of("sponge-dryer", "concrete-mixer", "mud-mixer")) {
            advanced(module, "place-delay break-delay switch-delay inventory-delay wait-for-server timeout log-cycles summary-interval");
        }
        advanced("schematic-printer", "confirmation-timeout retry-delay in-flight diagnostic-logging");
        advanced("auto-stripper", "verify-delay retry-delay max-attempts");
        advanced("random-path", "switch-delay verify-delay retry-delay max-attempts");
        advanced("auto-sponge", "timeout");
        advanced("trail-explorer", "search-lookahead elytra-follow-leg-chunks modern-block-threshold max-steps");
        advanced("map-art-bulk-copier", "wait-for-server clicks-per-tick");
    }

    /** @param sections titles and names of settings in turn */
    private static void tab(String module, String title, String... sections) {
        Map<String, String> all = new LinkedHashMap<>();
        for (int i = 0; i < sections.length; i += 2) all.put(sections[i], sections[i + 1]);
        TABS.computeIfAbsent(module, name -> new LinkedHashMap<>()).put(title, all);
    }

    private static void advanced(String module, String names) {
        ADVANCED.put(module, Set.of(names.split(" ")));
    }

    public static ModuleLayout of(Module module) {
        Set<String> advanced = ADVANCED.getOrDefault(module.name, Set.of());
        List<Section> groups = new ArrayList<>();
        int count = 0;
        for (SettingGroup group : module.settings) {
            List<Setting<?>> settings = new ArrayList<>();
            for (Setting<?> setting : group) settings.add(setting);
            count += settings.size();
            if (!settings.isEmpty()) groups.add(new Section(group.name, settings));
        }

        Map<String, Map<String, String>> planned = TABS.get(module.name);
        List<Tab> tabs = new ArrayList<>();
        if (planned == null) {
            if (groups.size() < 3 || count < TABS_FROM) tabs.add(new Tab("Settings", groups));
            else for (Section group : groups) tabs.add(new Tab(group.title(), List.of(group)));
            return new ModuleLayout(tabs, advanced);
        }

        Set<Setting<?>> placed = new HashSet<>();
        planned.forEach((title, sections) -> {
            List<Section> shown = new ArrayList<>();
            sections.forEach((name, names) -> {
                List<Setting<?>> settings = new ArrayList<>();
                for (String setting : names.split(" ")) {
                    Setting<?> found = module.settings.get(setting);
                    if (found != null && placed.add(found)) settings.add(found);
                }
                shown.add(new Section(name, settings));
            });
            tabs.add(new Tab(title, shown));
        });
        // A setting added later and forgotten here must not vanish
        List<Section> rest = new ArrayList<>();
        for (Section group : groups) {
            List<Setting<?>> left = new ArrayList<>(group.settings());
            left.removeAll(placed);
            if (!left.isEmpty()) rest.add(new Section(group.title(), left));
        }
        if (!rest.isEmpty()) tabs.add(new Tab("Other", rest));
        return new ModuleLayout(tabs, advanced);
    }

    /** Names in this class that no setting of the module has: a typo, or a setting that was renamed. */
    public static List<String> unknown(Module module) {
        List<String> unknown = new ArrayList<>();
        Set<String> names = new HashSet<>(ADVANCED.getOrDefault(module.name, Set.of()));
        TABS.getOrDefault(module.name, Map.of()).values().forEach(sections -> sections.values().forEach(list -> names.addAll(List.of(list.split(" ")))));
        for (String name : names) if (module.settings.get(name) == null) unknown.add(name);
        return unknown;
    }
}
