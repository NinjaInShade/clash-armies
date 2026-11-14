<span class="live-dot" title="Updated every hour"></span>

<style>
	.live-dot {
		display: block;
		width: var(--live-dot-size, 8px);
		height: var(--live-dot-size, 8px);
		border-radius: 50%;
		background-color: var(--upvote);
		box-shadow: 0 0 0 0 var(--upvote);
		animation: live-pulse 1s ease-out infinite;
	}

	@keyframes live-pulse {
		0% {
			box-shadow: 0 0 0 0 hsl(123, 69%, 60%, 0.6);
		}
		70%,
		100% {
			box-shadow: 0 0 0 6px hsl(123, 69%, 60%, 0);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.live-dot {
			animation: none;
		}
	}
</style>
