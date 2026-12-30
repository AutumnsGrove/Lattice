<script lang="ts">
	import { useFiresideAutoReading, type FiresideEditor } from "./auto-reading.svelte";

	let {
		open = false,
		content = "words",
		editor = null,
	}: {
		open?: boolean;
		content?: string;
		editor?: FiresideEditor | null;
	} = $props();

	useFiresideAutoReading({
		open: () => open,
		content: () => content,
		editor: () => editor,
	});
</script>
