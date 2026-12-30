package dev.onfocus.addon.mixin;

import dev.onfocus.addon.OnFocusAddon;
import meteordevelopment.meteorclient.gui.utils.Cell;
import meteordevelopment.meteorclient.gui.widgets.containers.WContainer;
import meteordevelopment.meteorclient.gui.widgets.containers.WWindow;
import meteordevelopment.meteorclient.systems.modules.Category;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

import java.util.ArrayList;
import java.util.List;

/**
 * Meteor puts every category in one row and starts another over it once the row is full. The addon's
 * windows are short, so they stand in three columns instead, two in a column. Only the place a window
 * starts at: one that was dragged stays where it was put.
 */
@Mixin(targets = "meteordevelopment.meteorclient.gui.screens.ModulesScreen$WCategoryController", remap = false)
public abstract class CategoryLayoutMixin extends WContainer {
    @Inject(method = "onCalculateWidgetPositions", at = @At("TAIL"), require = 0)
    private void onfocus$stackShortWindows(CallbackInfo info) {
        List<List<Category>> columns = List.of(
            List.of(OnFocusAddon.MAPS, OnFocusAddon.TRAVEL), List.of(OnFocusAddon.SURVIVAL, OnFocusAddon.MISC), List.of(OnFocusAddon.WORK));
        double pad = theme.scale(4), right = this.x + pad, total = 0;
        boolean ours = false;
        List<Cell<?>> after = new ArrayList<>();
        // Past the last window that isn't ours and is in the first row
        for (Cell<?> cell : cells) {
            if (!(cell.widget() instanceof WWindow window) || window.id == null) continue;
            if (window.id.equals(OnFocusAddon.MAPS.name)) {
                ours = true;
                continue;
            }
            if (ours) {
                // Search and Favorites come last: they go on after the addon's
                if (columns.stream().flatMap(List::stream).noneMatch(category -> category.name.equals(window.id))) after.add(cell);
                continue;
            }
            if (cell.y == this.y) right = Math.max(right, cell.x + cell.width + pad);
        }
        for (List<Category> column : columns) total += onfocus$width(column) + pad;
        double x = Math.max(this.x + pad, Math.min(right, meteordevelopment.meteorclient.utils.Utils.getWindowWidth() - total));
        for (List<Category> column : columns) {
            double y = this.y;
            for (Category category : column) {
                Cell<?> cell = onfocus$cell(category.name);
                if (cell == null) continue;
                cell.x = x;
                cell.y = y;
                cell.alignWidget();
                y += cell.height + pad;
            }
            x += onfocus$width(column) + pad;
        }
        double y = this.y;
        for (Cell<?> cell : after) {
            if (x + cell.width > meteordevelopment.meteorclient.utils.Utils.getWindowWidth()) return; // no room: where Meteor put it
            cell.x = x;
            cell.y = y;
            cell.alignWidget();
            y += cell.height + pad;
        }
    }

    private double onfocus$width(List<Category> column) {
        double width = 0;
        for (Category category : column) {
            Cell<?> cell = onfocus$cell(category.name);
            if (cell != null) width = Math.max(width, cell.width);
        }
        return width;
    }

    private Cell<?> onfocus$cell(String id) {
        for (Cell<?> cell : cells) if (cell.widget() instanceof WWindow window && id.equals(window.id)) return cell;
        return null;
    }
}
