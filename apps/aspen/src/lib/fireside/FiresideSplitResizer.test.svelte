<script lang="ts">
	import FiresideSplitResizer from "./FiresideSplitResizer.svelte";

	let { minWidth = 280, maxWidth = 640 } = $props();
</script>

<div class="row">
	<div class="fireside"></div>
	<FiresideSplitResizer {minWidth} {maxWidth} />
	<div class="editor-container"></div>
</div>
