using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using FsCheck;
using FsCheck.Fluent;
using FsCheck.Xunit;
using Microsoft.FSharp.Core;
using Shouldly;
using Xunit;

/// <summary>
/// The customer XML round-trip family (AB#1234). The named edges in
/// <see cref="CustomerXmlTests"/> keep the empty and hostile inputs; the law
/// covers the rest of the documented domain.
/// </summary>
public sealed class CustomerXmlPropertyTests
{
    /// <summary>
    /// The documented round trip: every valid customer survives render then
    /// parse unchanged.
    /// </summary>
    [Property(Arbitrary = [typeof(CustomerArbitraries)])]
    public void RenderThenParse_ForAnyValidCustomer_RestoresOriginal(Customer original)
    {
        // Act
        bool restored = ComposesToIdentityByParsing(CustomerXml.Render, CustomerXml.Parse, original);

        // Assert
        restored.ShouldBeTrue($"render then parse must restore {original}");
    }

    /// <summary>
    /// The generator reaches every documented name, not only the common one.
    /// </summary>
    [Fact]
    public void ValidCustomer_reachesEveryDocumentedName()
    {
        // Act
        IReadOnlyList<Customer> samples = Gen.Sample(
            CustomerArbitraries.ValidCustomer().Generator,
            200,
            new Rnd(1234567890UL, 987654321UL),
            50);

        // Assert
        string names = string.Join(
            ",",
            samples.Select(customer => customer.Name).Distinct().Order());
        names.ShouldBe("Ada,Alan,Grace");
    }

    private static readonly Customer Original = new(1, "Alan");

    public static TheoryData<MutationCase> ComposesToIdentityMutations() =>
    [
        new MutationCase("control: the real render and parse restore the customer", Expected: true,
            () => ComposesToIdentityByParsing(CustomerXml.Render, CustomerXml.Parse, Original)),
        new MutationCase("a parse that uppercases the name must be caught by the equality clause", Expected: false,
            () => ComposesToIdentityByParsing(CustomerXml.Render, UppercasingParse, Original))
    ];

    [Theory]
    [MemberData(nameof(ComposesToIdentityMutations))]
    public void RenderThenParse_WhenTheImplementationIsMutated_IsFalsified(MutationCase mutation)
    {
        // Act
        bool verdict = mutation.Judge();

        // Assert
        verdict.ShouldBe(mutation.Expected, mutation.Because);
    }

    /// <summary>Mutant: uppercases the name, so the name clause must reject it.</summary>
    private static Customer UppercasingParse(string xml)
    {
        Customer parsed = CustomerXml.Parse(xml);
        return parsed with { Name = parsed.Name.ToUpperInvariant() };
    }

    [Theory]
    [MemberData(nameof(CustomerXmlSeeds.All), MemberType = typeof(CustomerXmlSeeds))]
    public void RenderThenParse_WhenReplayingARecordedSeed_RestoresOriginal(SeedCase seed)
    {
        // Arrange
        string[] parts = seed.Seed.Split(',');
        ulong seedValue = ulong.Parse(parts[0], CultureInfo.InvariantCulture);
        ulong gamma = ulong.Parse(parts[1], CultureInfo.InvariantCulture);
        Replay replay = new(new Rnd(seedValue, gamma), null);
        Property law = Prop.ForAll(
            CustomerArbitraries.ValidCustomer(),
            (Customer original) => ComposesToIdentityByParsing(CustomerXml.Render, CustomerXml.Parse, original));

        // Act / Assert
        Check.One(Config.QuickThrowOnFailure.WithReplay(FSharpOption<Replay>.Some(replay)), law);
    }

    /// <summary>
    /// The round-trip law: for any customer the pair admits, rendering and
    /// parsing returns the original.
    /// </summary>
    private static bool ComposesToIdentityByParsing(
        Func<Customer, string> render,
        Func<string, Customer> parse,
        Customer original) =>
        parse(render(original)) == original;
}
