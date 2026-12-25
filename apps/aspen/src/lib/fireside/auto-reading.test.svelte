<script lang="ts">
	import { useFiresideAutoReading, type FiresideEditor } from "./auto-reading.svelte";

	let {
		open = false,
		content = "words",
		editor = null,
	} = $props<{
		open?: boolean;
		content?: string;
		editor?: FiresideEditor | null;
	}>();

	useFiresideAutoReading({
		open: () => open,
		content: () => content,
		editor: () => editor,
	});
</script>
