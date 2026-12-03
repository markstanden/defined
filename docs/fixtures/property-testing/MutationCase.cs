using System;

/// <summary>
/// One row of a canary's mutation matrix: the judgement that runs the implementation or mutant
/// through its clause, the verdict that judgement must return, and the reason the verdict is
/// expected. ToString() names the case in the runner.
/// </summary>
public sealed record MutationCase(string Because, bool Expected, Func<bool> Judge)
{
    public override string ToString() => Because;
}
